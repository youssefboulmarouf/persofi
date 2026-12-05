import { TransactionJson, TransactionTypeEnum } from "../../../model/PersofiModels";

// Quick expense rules (R1-13). The total is the source of truth: the user enters total and,
// optionally, tax; subtotal is derived as total − tax. All arithmetic is in integer cents so
// display values never drift; the backend re-checks everything with decimals and decides.

/** Largest amount a Decimal(10,2) column holds, in cents. */
export const MAX_CENTS = 9_999_999_999;

export type MoneyResult = { cents: number } | { error: string };

/**
 * Parses a typed amount into cents. Accepts "12", "12.3", "12.34" and a comma as the decimal
 * mark; rejects anything else, more than 2 decimals, and amounts past Decimal(10,2).
 */
export function parseMoney(input: string): MoneyResult | null {
    const text = input.trim().replace(",", ".");
    if (text === "") return null;
    const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
    if (!match) return { error: "Enter an amount like 12.34" };
    const [, whole, fraction = ""] = match;
    if (fraction.length > 2) return { error: "Use at most 2 decimal places" };
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) {
        return { error: "Amount is too large" };
    }
    return { cents };
}

/** Formats cents as a plain 2-decimal amount, e.g. 2150 → "21.50". */
export function formatCents(cents: number): string {
    const sign = cents < 0 ? "-" : "";
    const abs = Math.abs(cents);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export interface QuickExpenseInput {
    date: string; // YYYY-MM-DD
    payAccountId: number | null;
    total: string;
    tax: string;
    storeId: number | null;
    personId: number | null;
    notes: string;
}

export type QuickExpenseField = "date" | "payAccountId" | "total" | "tax";
export type QuickExpenseErrors = Partial<Record<QuickExpenseField, string>>;

export interface QuickExpenseAmounts {
    totalCents: number | null;
    taxCents: number;
    /** total − tax, when both are valid and the result is positive. */
    subtotalCents: number | null;
}

/** The amounts as far as they can be read right now, for the live subtotal display. */
export function amountsOf(input: QuickExpenseInput): QuickExpenseAmounts {
    const total = parseMoney(input.total);
    const tax = parseMoney(input.tax);
    const totalCents = total && "cents" in total ? total.cents : null;
    const taxCents = tax === null ? 0 : "cents" in tax ? tax.cents : NaN;
    const subtotal =
        totalCents !== null && Number.isFinite(taxCents) ? totalCents - taxCents : null;
    return {
        totalCents,
        taxCents,
        subtotalCents: subtotal !== null && subtotal > 0 ? subtotal : null,
    };
}

/** Field errors, in the form's field order; an empty object means the input can be saved. */
export function validateQuickExpense(input: QuickExpenseInput): QuickExpenseErrors {
    const errors: QuickExpenseErrors = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) {
        errors.date = "Enter a date";
    }
    if (input.payAccountId === null) errors.payAccountId = "Choose the account you paid with";

    const total = parseMoney(input.total);
    if (total === null) errors.total = "Enter the total";
    else if ("error" in total) errors.total = total.error;
    else if (total.cents <= 0) errors.total = "Total must be more than 0";

    const tax = parseMoney(input.tax);
    if (tax !== null && "error" in tax) {
        errors.tax = tax.error;
    } else if (tax !== null && total !== null && "cents" in total && total.cents > 0) {
        if (tax.cents >= total.cents) errors.tax = "Tax must be less than the total";
    }
    return errors;
}

/**
 * The request for a valid quick expense. Always sends all three amounts: grandTotal = total,
 * taxTotal = tax (0 when blank), subtotal = total − tax. No items, and never a summary item.
 */
export function buildQuickExpense(input: QuickExpenseInput): TransactionJson {
    const { totalCents, taxCents } = amountsOf(input);
    if (totalCents === null || !Number.isFinite(taxCents)) {
        throw new Error("buildQuickExpense needs input that passed validateQuickExpense");
    }
    return {
        id: 0,
        // YYYY-MM-DD parses as UTC midnight, the calendar day the backend's dating rules use.
        date: new Date(input.date),
        type: TransactionTypeEnum.EXPENSE,
        notes: input.notes.trim(),
        processed: false,
        items: [],
        payAccountId: input.payAccountId,
        counterpartyAccountId: null,
        storeId: input.storeId,
        personId: input.personId,
        refundOfId: null,
        subtotal: (totalCents - taxCents) / 100,
        taxTotal: taxCents / 100,
        grandTotal: totalCents / 100,
        amount: 0,
    };
}

/** Today's date in the user's time zone, as YYYY-MM-DD. */
export function todayLocal(now = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
