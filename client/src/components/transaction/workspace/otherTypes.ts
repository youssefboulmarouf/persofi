import {
    AccountTypeEnum,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";
import { QuickExpenseErrors, formatCents, parseMoney, validateQuickExpense } from "./quickExpense";

// Income, Transfer and Credit payment (R1-16): one amount between accounts. The account rules
// are docs/POSTING_MATRIX.md §5; the backend re-checks everything and decides.

export type AmountEntryType =
    TransactionTypeEnum.INCOME | TransactionTypeEnum.TRANSFER | TransactionTypeEnum.CREDIT_PAYMENT;

const SPENDABLE = [AccountTypeEnum.DEBIT, AccountTypeEnum.CASH, AccountTypeEnum.SAVING];

export interface AccountSide {
    label: string;
    /** Account types this side accepts (posting matrix §5). */
    accountTypes: AccountTypeEnum[];
    missing: string;
}

/** The accounts each type moves money between. Income has no "from" side. */
export const ACCOUNT_SIDES: Record<AmountEntryType, { from: AccountSide | null; to: AccountSide }> =
    {
        [TransactionTypeEnum.INCOME]: {
            from: null,
            to: {
                label: "Deposit to",
                accountTypes: SPENDABLE,
                missing: "Choose the account it goes into",
            },
        },
        [TransactionTypeEnum.TRANSFER]: {
            from: {
                label: "From",
                accountTypes: SPENDABLE,
                missing: "Choose the account it comes from",
            },
            to: { label: "To", accountTypes: SPENDABLE, missing: "Choose the account it goes to" },
        },
        [TransactionTypeEnum.CREDIT_PAYMENT]: {
            from: {
                label: "Pay from",
                accountTypes: SPENDABLE,
                missing: "Choose the account you paid from",
            },
            to: {
                label: "Credit card",
                accountTypes: [AccountTypeEnum.CREDIT],
                missing: "Choose the credit card you paid off",
            },
        },
    };

export interface AmountEntryInput {
    date: string; // YYYY-MM-DD
    fromAccountId: number | null;
    toAccountId: number | null;
    amount: string;
    notes: string;
}

export type AmountEntryField = "date" | "fromAccountId" | "toAccountId" | "amount";
export type AmountEntryErrors = Partial<Record<AmountEntryField, string>>;

/** Field errors, in the form's field order; an empty object means the input can be saved. */
export function validateAmountEntry(
    type: AmountEntryType,
    input: AmountEntryInput,
): AmountEntryErrors {
    const sides = ACCOUNT_SIDES[type];
    const errors: AmountEntryErrors = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) {
        errors.date = "Enter a date";
    }
    if (sides.from && input.fromAccountId === null) errors.fromAccountId = sides.from.missing;
    if (input.toAccountId === null) errors.toAccountId = sides.to.missing;
    else if (sides.from && input.toAccountId === input.fromAccountId) {
        errors.toAccountId = "Choose a different account from the one it comes from";
    }
    const amount = parseMoney(input.amount);
    if (amount === null) errors.amount = "Enter the amount";
    else if ("error" in amount) errors.amount = amount.error;
    else if (amount.cents <= 0) errors.amount = "Amount must be more than 0";
    return errors;
}

/** The request for a valid entry: the amount in `amount`, the expense totals all 0 (§2). */
export function buildAmountEntry(type: AmountEntryType, input: AmountEntryInput): TransactionJson {
    const amount = parseMoney(input.amount);
    if (!amount || "error" in amount || Object.keys(validateAmountEntry(type, input)).length) {
        throw new Error("buildAmountEntry needs input that passed validateAmountEntry");
    }
    return {
        id: 0,
        date: new Date(input.date),
        type,
        notes: input.notes.trim(),
        processed: false,
        items: [],
        payAccountId: ACCOUNT_SIDES[type].from ? input.fromAccountId : null,
        counterpartyAccountId: input.toAccountId,
        storeId: null,
        personId: null,
        refundOfId: null,
        subtotal: 0,
        taxTotal: 0,
        grandTotal: 0,
        amount: amount.cents / 100,
    };
}

// Refunds (R1-16) start from a processed expense and go back to the account it was paid
// from (§4). The total is the source of truth, as for an expense: subtotal = total − tax.

export interface RefundInput {
    date: string;
    total: string;
    tax: string;
    notes: string;
}

export type RefundField = "date" | "total" | "tax";
export type RefundErrors = Partial<Record<RefundField, string>>;

/** Server amounts are 2-decimal numbers; in cents they are exact. */
export const toCents = (amount: number) => Math.round(amount * 100);

/**
 * Field errors for a refund. The total must stay within `remainingCents`, the amount not yet
 * refunded by processed refunds (null while it is unknown). Tax follows the expense rule.
 */
export function validateRefund(input: RefundInput, remainingCents: number | null): RefundErrors {
    const { date, total, tax }: QuickExpenseErrors = validateQuickExpense({
        ...input,
        payAccountId: 0, // fixed by the original expense, not entered
        storeId: null,
        personId: null,
    });
    const errors: RefundErrors = {};
    if (date) errors.date = date;
    if (total) errors.total = total;
    else if (remainingCents !== null) {
        const parsed = parseMoney(input.total);
        if (parsed && "cents" in parsed && parsed.cents > remainingCents) {
            errors.total =
                remainingCents === 0
                    ? "Nothing is left to refund"
                    : `Only ${formatCents(remainingCents)} is left to refund`;
        }
    }
    if (tax) errors.tax = tax;
    return errors;
}

/** The refund draft for a valid input: back to the original's pay account, store and person kept. */
export function buildRefund(input: RefundInput, original: TransactionJson): TransactionJson {
    const total = parseMoney(input.total);
    const tax = parseMoney(input.tax);
    if (!total || "error" in total || (tax && "error" in tax)) {
        throw new Error("buildRefund needs input that passed validateRefund");
    }
    const taxCents = tax ? tax.cents : 0;
    return {
        id: 0,
        date: new Date(input.date),
        type: TransactionTypeEnum.REFUND,
        notes: input.notes.trim(),
        processed: false,
        items: [],
        payAccountId: null,
        counterpartyAccountId: original.payAccountId,
        storeId: original.storeId,
        personId: original.personId,
        refundOfId: original.id,
        subtotal: (total.cents - taxCents) / 100,
        taxTotal: taxCents / 100,
        grandTotal: total.cents / 100,
        amount: 0,
    };
}
