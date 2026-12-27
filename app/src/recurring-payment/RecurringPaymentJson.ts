import { createHash } from "crypto";
import { Prisma, RecurringPayment } from "@prisma/client";
import { TransactionJson } from "../transaction/TransactionJson";
import { TransactionTypeEnum } from "../transaction/TransactionType";
import { Money } from "../utilities/Money";
import BadRequestError from "../utilities/errors/BadRequestError";
import { chargeDay, parseMonth } from "./DueMonths";

// Together they fit Transaction.notes (191 characters), where a draft carries both.
const MAX_NAME = 80;
const MAX_NOTES = 100;

/** What the user sets. `active` changes only through pause and resume. */
export interface RecurringPaymentInput {
    name: string;
    amount: Prisma.Decimal;
    dayOfMonth: number;
    startMonth: string;
    payAccountId: number;
    storeId: number | null;
    personId: number | null;
    categoryId: number | null;
    notes: string | null;
}

export interface RecurringPaymentJson extends Omit<RecurringPaymentInput, "amount"> {
    id: number;
    amount: number;
    active: boolean;
    /** Skipped months that would come due again if the skip were undone, oldest first. */
    skippedMonths: string[];
}

export interface DuePaymentJson {
    recurringPaymentId: number;
    month: string;
    /** The charge date, YYYY-MM-DD. */
    date: string;
    name: string;
    amount: number;
    payAccountId: number;
    accountName: string;
    accountActive: boolean;
    /** Identifies the settings listed; sent back when adding, to catch a change since. */
    revision: string;
}

export function parsePositiveMoney(value: unknown, field: string): Prisma.Decimal {
    BadRequestError.throwIf(value == null, "Amount is required", field);
    const amount = Money.parse(value as number, field);
    BadRequestError.throwIf(Money.compare(amount, 0) <= 0, "Amount must be more than 0", field);
    return amount;
}

export function parseId(value: unknown, field: string): number {
    return Number.isInteger(value) && (value as number) > 0
        ? (value as number)
        : BadRequestError.reject(`${field} must be a positive integer`, field);
}

const optionalId = (value: unknown, field: string) =>
    value == null ? null : parseId(value, field);

function text(value: unknown, field: string, max: number): string {
    if (value == null) return "";
    if (typeof value !== "string") return BadRequestError.reject(`${field} must be text`, field);
    const trimmed = value.trim();
    BadRequestError.throwIf(
        trimmed.length > max,
        `${field} must be at most ${max} characters`,
        field,
    );
    return trimmed;
}

export function parseRecurringPayment(body: any): RecurringPaymentInput {
    if (body == null || typeof body !== "object") {
        return BadRequestError.reject("Recurring payment must be an object");
    }
    const name = text(body.name, "name", MAX_NAME);
    BadRequestError.throwIf(name === "", "Name is required", "name");
    BadRequestError.throwIf(
        !Number.isInteger(body.dayOfMonth) || body.dayOfMonth < 1 || body.dayOfMonth > 31,
        "Day of the month must be between 1 and 31",
        "dayOfMonth",
    );
    return {
        name,
        amount: parsePositiveMoney(body.amount, "amount"),
        dayOfMonth: body.dayOfMonth,
        startMonth: parseMonth(body.startMonth, "startMonth"),
        payAccountId: parseId(body.payAccountId, "payAccountId"),
        storeId: optionalId(body.storeId, "storeId"),
        personId: optionalId(body.personId, "personId"),
        categoryId: optionalId(body.categoryId, "categoryId"),
        notes: text(body.notes, "notes", MAX_NOTES) || null,
    };
}

export function toRecurringPaymentJson(
    stored: RecurringPayment,
    skippedMonths: string[],
): RecurringPaymentJson {
    return { ...stored, amount: Money.serialize(stored.amount), skippedMonths };
}

/**
 * A fingerprint of everything that shapes a draft. Contents rather than a version number, like
 * R1-22's check, so it needs no column. The usual amount is part of it: a price changed after
 * the list was shown must be seen, even though the amount to add is the user's own.
 */
export function revisionOf(payment: RecurringPayment): string {
    const settings = [
        payment.name,
        Money.parse(payment.amount).toFixed(2),
        payment.dayOfMonth,
        payment.payAccountId,
        payment.storeId,
        payment.personId,
        payment.categoryId,
        payment.notes,
    ];
    return createHash("sha256").update(JSON.stringify(settings)).digest("hex");
}

/**
 * The draft for one month: an Expense without tax. A category is stored on items, so a payment
 * with one gets a single real line (the payment itself); without one it has no items.
 */
export function draftFor(
    payment: RecurringPayment,
    month: string,
    amount: Prisma.Decimal,
): TransactionJson {
    const money = Money.serialize(amount);
    return TransactionJson.from({
        id: 0,
        date: `${chargeDay(month, payment.dayOfMonth)}T00:00:00.000Z`,
        type: TransactionTypeEnum.EXPENSE,
        notes: payment.notes ? `${payment.name} — ${payment.notes}` : payment.name,
        processed: false,
        payAccountId: payment.payAccountId,
        counterpartyAccountId: null,
        storeId: payment.storeId,
        personId: payment.personId,
        refundOfId: null,
        subtotal: money,
        taxTotal: 0,
        grandTotal: money,
        amount: 0,
        items:
            payment.categoryId === null
                ? []
                : [
                      {
                          description: payment.name,
                          quantity: 1,
                          unitPrice: money,
                          lineTotal: money,
                          categoryId: payment.categoryId,
                      },
                  ],
    });
}
