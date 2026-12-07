import { TransactionJson, TransactionTypeEnum } from "../../model/PersofiModels";

// Filtering for the transactions list (R1-18). The server sends the list newest first
// (date desc, id desc); filtering keeps that order and never re-sorts.

export type StatusFilter = "all" | "draft" | "processed";

export interface TransactionFilters {
    searchTerm: string;
    type: TransactionTypeEnum | null;
    status: StatusFilter;
    startDate: Date | null;
    endDate: Date | null;
}

export interface FilteredTransactions {
    shown: TransactionJson[];
    /** Drafts that match every filter except the dates, so the user can find them. */
    hiddenDrafts: number;
}

/** The transaction's calendar day at local midnight, or NaN. */
const dayOf = (t: TransactionJson): number =>
    // The date arrives as an ISO string; take YYYY-MM-DD to avoid a UTC→local day shift.
    new Date(String(t.date).slice(0, 10) + "T00:00:00").getTime();

export function filterTransactions(
    transactions: TransactionJson[],
    filters: TransactionFilters,
): FilteredTransactions {
    const q = filters.searchTerm.toLowerCase().trim();
    const startTs = filters.startDate ? new Date(filters.startDate).setHours(0, 0, 0, 0) : null;
    const endTs = filters.endDate ? new Date(filters.endDate).setHours(23, 59, 59, 999) : null;

    const shown: TransactionJson[] = [];
    let hiddenDrafts = 0;
    for (const t of transactions) {
        const day = dayOf(t);
        if (Number.isNaN(day)) continue;
        if (t.type === TransactionTypeEnum.INIT_BALANCE) continue;
        if (q && !(t.notes ?? "").toLowerCase().includes(q)) continue;
        if (filters.type !== null && t.type !== filters.type) continue;
        if (filters.status === "draft" && t.processed) continue;
        if (filters.status === "processed" && !t.processed) continue;
        const inDates = (startTs === null || day >= startTs) && (endTs === null || day <= endTs);
        if (inDates) shown.push(t);
        else if (!t.processed) hiddenDrafts++;
    }
    return { shown, hiddenDrafts };
}
