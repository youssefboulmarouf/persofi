import { TransactionJson } from "../../model/PersofiModels";

// Which drafts "Process all drafts" posts, and in what order (R1-22).

export interface DraftBatch {
    /** Drafts dated today or earlier, oldest first; the lower id first on the same day. */
    ready: TransactionJson[];
    /** Drafts dated after today. Posting one would block every earlier one on its account. */
    future: number;
}

/** The calendar day as YYYY-MM-DD. The server's back-dating rule compares days, not times. */
export const dayText = (t: TransactionJson): string => String(t.date).slice(0, 10);

/** `today` is the user's local day, as YYYY-MM-DD. */
export function planDraftBatch(transactions: TransactionJson[], today: string): DraftBatch {
    const drafts = transactions.filter((t) => !t.processed);
    const ready = drafts
        .filter((t) => dayText(t) <= today)
        .sort((a, b) => dayText(a).localeCompare(dayText(b)) || a.id - b.id);
    return { ready, future: drafts.length - ready.length };
}
