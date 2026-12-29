import { TransactionItemJson } from "../../../model/PersofiModels";
import { MAX_CENTS, formatCents, parseMoney } from "./quickExpense";

// Inline item rows (R1-15). Itemization is optional and informational: rows never change the
// transaction total and an unallocated amount never blocks saving. All arithmetic is in
// integers (cents, and hundredths for quantities) so display values never drift. The backend
// stays authoritative; `allocationOf` mirrors its `computeAllocation` and is tested against
// the same cases.

export type ItemField = "description" | "quantity" | "unitPrice" | "lineTotal";

export interface ItemRow {
    /** Stable client id: React key and focus target. Never sent. */
    key: string;
    description: string;
    quantity: string;
    unitPrice: string;
    lineTotal: string;
    categoryId: number | null;
    variantId: number | null;
    brandId: number | null;
    /**
     * Which of unit price and line total the user typed last; the other one follows it. A
     * receipt gives one or the other, so either may be the starting point.
     */
    lastTyped: "unitPrice" | "lineTotal";
}

export function emptyRow(key: string): ItemRow {
    return {
        key,
        description: "",
        quantity: "1",
        unitPrice: "",
        lineTotal: "",
        categoryId: null,
        variantId: null,
        brandId: null,
        lastTyped: "unitPrice",
    };
}

/** A row nobody has filled in. Blank rows are ignored when saving. */
export function isBlank(row: ItemRow): boolean {
    return (
        row.description.trim() === "" &&
        ["", "1"].includes(row.quantity.trim()) &&
        row.unitPrice.trim() === "" &&
        row.lineTotal.trim() === "" &&
        row.categoryId === null &&
        row.variantId === null &&
        row.brandId === null
    );
}

const cents = (text: string): number | null => {
    const parsed = parseMoney(text);
    return parsed && "cents" in parsed ? parsed.cents : null;
};

/** Quantity in hundredths (Decimal(10,2), like the column), or null if not a valid quantity. */
const hundredths = (text: string): number | null => {
    const value = cents(text);
    return value !== null && value > 0 ? value : null;
};

/** quantity × unit price, rounded half-up to the cent like the backend. */
export function lineTotalCents(quantityHundredths: number, unitPriceCents: number): number {
    const product = BigInt(quantityHundredths) * BigInt(unitPriceCents);
    return Number((product + BigInt(50)) / BigInt(100));
}

/** line total ÷ quantity, rounded half-up to the cent. */
export function unitPriceCents(lineTotal: number, quantityHundredths: number): number {
    const q = BigInt(quantityHundredths);
    return Number((BigInt(lineTotal) * BigInt(200) + q) / (BigInt(2) * q));
}

/** Recomputes whichever of unit price and line total the user didn't type last. */
function derive(row: ItemRow): ItemRow {
    const quantity = hundredths(row.quantity);
    if (row.lastTyped === "unitPrice") {
        if (row.unitPrice.trim() === "") return { ...row, lineTotal: "" };
        const price = cents(row.unitPrice);
        if (quantity === null || price === null) return row;
        return { ...row, lineTotal: formatCents(lineTotalCents(quantity, price)) };
    }
    if (row.lineTotal.trim() === "") return { ...row, unitPrice: "" };
    const total = cents(row.lineTotal);
    if (quantity === null || total === null) return row;
    return { ...row, unitPrice: formatCents(unitPriceCents(total, quantity)) };
}

/** The row after the user types `value` into `field`, with the dependent amount recomputed. */
export function editRow(row: ItemRow, field: ItemField, value: string): ItemRow {
    const edited = { ...row, [field]: value };
    if (field === "unitPrice" || field === "lineTotal") edited.lastTyped = field;
    return field === "description" ? edited : derive(edited);
}

export type ItemErrors = Partial<Record<ItemField, string>>;

/** Field errors of one row, in field order. Blank rows have none: they are left out. */
export function rowErrors(row: ItemRow): ItemErrors {
    if (isBlank(row)) return {};
    const errors: ItemErrors = {};
    if (row.description.trim() === "" && row.variantId === null) {
        errors.description = "Describe the item or pick a variant";
    }
    const quantity = parseMoney(row.quantity);
    if (quantity === null) errors.quantity = "Enter a quantity";
    else if ("error" in quantity)
        errors.quantity = quantity.error.replace("an amount", "a quantity");
    else if (quantity.cents <= 0) errors.quantity = "Quantity must be more than 0";

    const price = parseMoney(row.unitPrice);
    if (price !== null && "error" in price) errors.unitPrice = price.error;
    const total = parseMoney(row.lineTotal);
    if (total === null) {
        if (!errors.quantity && !errors.unitPrice) errors.lineTotal = "Enter a price or line total";
    } else if ("error" in total) {
        errors.lineTotal = total.error;
    }
    if (!errors.lineTotal && total && "cents" in total && total.cents > MAX_CENTS) {
        errors.lineTotal = "Amount is too large";
    }
    return errors;
}

/** True when the line total isn't quantity × unit price, as the backend checks it. */
export function hasLineMismatch(row: ItemRow): boolean {
    const quantity = hundredths(row.quantity);
    const price = cents(row.unitPrice);
    const total = cents(row.lineTotal);
    if (quantity === null || price === null || total === null) return false;
    return lineTotalCents(quantity, price) !== total;
}

export enum ItemizationStatus {
    NOT_ITEMIZED = "NOT_ITEMIZED",
    PARTIAL = "PARTIAL",
    NEEDS_REVIEW = "NEEDS_REVIEW",
    COMPLETE = "COMPLETE",
}

export interface ItemAllocation {
    /** What the items should add up to: the subtotal (total − tax). Null until it is known. */
    targetCents: number | null;
    allocatedCents: number;
    /** target − allocated; negative when items exceed the subtotal. */
    unallocatedCents: number | null;
    /** Null while the target is unknown and there are items. */
    status: ItemizationStatus | null;
}

/**
 * Mirror of the backend's `computeAllocation` (app/src/transaction/TransactionAllocation.ts):
 * no items → NOT_ITEMIZED; items over the subtotal or a line total ≠ quantity × price →
 * NEEDS_REVIEW; exactly the subtotal → COMPLETE; otherwise PARTIAL. Display only.
 */
export function allocationOf(subtotalCents: number | null, rows: ItemRow[]): ItemAllocation {
    const items = rows.filter((row) => !isBlank(row));
    const allocatedCents = items.reduce((sum, row) => sum + (cents(row.lineTotal) ?? 0), 0);
    if (items.length === 0) {
        return {
            targetCents: subtotalCents,
            allocatedCents: 0,
            unallocatedCents: subtotalCents,
            status: ItemizationStatus.NOT_ITEMIZED,
        };
    }
    if (subtotalCents === null) {
        return { targetCents: null, allocatedCents, unallocatedCents: null, status: null };
    }
    const unallocatedCents = subtotalCents - allocatedCents;
    let status: ItemizationStatus;
    if (unallocatedCents < 0 || items.some(hasLineMismatch))
        status = ItemizationStatus.NEEDS_REVIEW;
    else if (unallocatedCents === 0) status = ItemizationStatus.COMPLETE;
    else status = ItemizationStatus.PARTIAL;
    return { targetCents: subtotalCents, allocatedCents, unallocatedCents, status };
}

/**
 * Ids the form can confirm against its loaded, active lists, and the categories the draft was
 * saved with; anything else is sent as null.
 */
export interface ItemReferences {
    categoryIds: Set<number>;
    brandIds: Set<number>;
    /** Variants an item may have, with the label used as a description when none was typed. */
    variantLabels: Map<number, string>;
}

/**
 * The items to send: blank rows left out, the typed description kept as is (it needs no
 * mapping), and a variant's label used only when no description was typed. Rows must have
 * passed `rowErrors`.
 */
export function buildItems(rows: ItemRow[], refs: ItemReferences): TransactionItemJson[] {
    return rows
        .filter((row) => !isBlank(row))
        .map((row) => {
            const quantity = hundredths(row.quantity);
            const total = cents(row.lineTotal);
            if (quantity === null || total === null || Object.keys(rowErrors(row)).length) {
                throw new Error("buildItems needs rows that passed rowErrors");
            }
            const price = cents(row.unitPrice) ?? unitPriceCents(total, quantity);
            const variantId =
                row.variantId !== null && refs.variantLabels.has(row.variantId)
                    ? row.variantId
                    : null;
            const description =
                row.description.trim() ||
                (variantId !== null ? (refs.variantLabels.get(variantId) ?? "") : "");
            return {
                id: 0,
                transactionId: 0,
                description,
                quantity: quantity / 100,
                unitPrice: price / 100,
                lineTotal: total / 100,
                categoryId:
                    row.categoryId !== null && refs.categoryIds.has(row.categoryId)
                        ? row.categoryId
                        : null,
                variantId,
                brandId:
                    row.brandId !== null && refs.brandIds.has(row.brandId) ? row.brandId : null,
            };
        });
}
