import { TransactionJson } from "../../../model/PersofiModels";

// R1-14: remembered defaults and recent ranking for quick entry.

const STORAGE_KEY = "persofi.quickExpense.lastUsed";

export interface RememberedDefaults {
    payAccountId: number | null;
    personId: number | null;
}

const NOTHING: RememberedDefaults = { payAccountId: null, personId: null };

const asId = (value: unknown): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

/**
 * The last pay account and person saved from quick entry. Storage can be missing, blocked
 * (private windows, disabled site data) or hold anything; every such case means "nothing
 * remembered", silently, since remembering is only a convenience.
 */
export function readRemembered(): RememberedDefaults {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return NOTHING;
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        return {
            payAccountId: asId(parsed?.payAccountId),
            personId: asId(parsed?.personId),
        };
    } catch {
        return NOTHING;
    }
}

/** Remembers the choices of a successful save. Fails silently if storage is unavailable. */
export function remember(defaults: RememberedDefaults): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults));
    } catch {
        // Not remembering is fine; the next entry just starts empty.
    }
}

/**
 * Ids used by the most recent transactions, newest first and without repeats. Recency is
 * the transaction date, then the id (later entries win a same-day tie).
 */
export function recentIds(
    transactions: TransactionJson[],
    pick: (transaction: TransactionJson) => number | null,
    limit = 5,
): number[] {
    const time = (t: TransactionJson) => new Date(t.date).getTime() || 0;
    const newestFirst = [...transactions].sort((a, b) => time(b) - time(a) || b.id - a.id);
    const ids: number[] = [];
    for (const transaction of newestFirst) {
        const id = pick(transaction);
        if (id !== null && id !== undefined && !ids.includes(id)) {
            ids.push(id);
            if (ids.length === limit) break;
        }
    }
    return ids;
}

/**
 * Puts recently used options first, in recency order, followed by the rest in their given
 * (alphabetical) order. Recent ids that aren't among the options (inactive, deleted) are skipped.
 */
export function rankByRecent<T extends { id: number }>(
    options: T[],
    recent: number[],
): { options: T[]; isRecent: (option: T) => boolean } {
    const recentOptions = recent
        .map((id) => options.find((option) => option.id === id))
        .filter((option): option is T => option !== undefined);
    const recentSet = new Set(recentOptions.map((option) => option.id));
    return {
        options: [...recentOptions, ...options.filter((option) => !recentSet.has(option.id))],
        isRecent: (option) => recentSet.has(option.id),
    };
}
