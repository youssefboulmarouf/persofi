import { TransactionJson } from "../../../model/PersofiModels";
import { formatCents } from "./quickExpense";
import { ItemRow } from "./itemRows";
import { toCents } from "./otherTypes";

// Opening a stored draft in its workspace form (R1-17): the stored values as the form's text.

/** The stored calendar day as YYYY-MM-DD. Dates are stored as UTC midnight of that day. */
export function dateOnly(date: Date | string): string {
    const iso = typeof date === "string" ? date : date.toISOString();
    return iso.slice(0, 10);
}

/** A stored amount as the form types it: "12.50"; blank for 0 when the field is optional. */
export function moneyText(amount: number | null | undefined, blankWhenZero = false): string {
    const cents = toCents(Number(amount ?? 0));
    return blankWhenZero && cents === 0 ? "" : formatCents(cents);
}

/** Stored items as editable rows, in order, each with a fresh stable key. */
export function rowsFromItems(draft: TransactionJson, newKey: () => string): ItemRow[] {
    return draft.items.map((item) => ({
        key: newKey(),
        description: item.description ?? "",
        quantity: String(Number(item.quantity)),
        unitPrice: moneyText(item.unitPrice),
        lineTotal: moneyText(item.lineTotal),
        categoryId: item.categoryId,
        variantId: item.variantId,
        brandId: item.brandId,
        lastTyped: "unitPrice",
    }));
}

/**
 * Maps a request field the server named (R1-09) to the form's own field, e.g.
 * "items[2].lineTotal" → the row sent third. Null when the form has no matching field; the
 * message is then shown for the whole form only.
 */
export function itemFieldOf(field: string | null): { index: number; field: string } | null {
    const match = /^items\[(\d+)\]\.(\w+)$/.exec(field ?? "");
    return match ? { index: Number(match[1]), field: match[2] } : null;
}
