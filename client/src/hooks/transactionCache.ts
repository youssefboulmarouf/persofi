import { QueryClient } from "@tanstack/react-query";
import { TransactionJson, TransactionTypeEnum } from "../model/PersofiModels";
import { fetchTransactions } from "../api/TransactionsApi";
import { holdUntilLoaded } from "./postingActivity";

// Targeted cache updates after transaction writes (R1-19). Every write answers with the stored
// transaction (the same shape as GET /api/transactions/:id), so the caches take the server's
// answer as it is instead of refetching the whole list.

export const transactionKeys = {
    list: ["transactions"] as const,
    detail: (id: number) => ["transactions", id] as const,
    refundable: (id: number) => ["transactions", id, "refundable"] as const,
};

export const recurringKeys = {
    all: ["recurring-payments"] as const,
    list: ["recurring-payments", "list"] as const,
    /** Every day's due list, without the payments themselves. */
    allDue: ["recurring-payments", "due"] as const,
    due: (today: string) => ["recurring-payments", "due", today] as const,
};

const time = (t: TransactionJson) => new Date(t.date).getTime();

/** The server's list order: newest date first, and the later id first on the same date. */
export function listOrder(a: TransactionJson, b: TransactionJson): number {
    return time(b) - time(a) || b.id - a.id;
}

/** The list with `saved` replacing its old copy, at the place the server would put it. */
export function placeInList(
    list: TransactionJson[] | undefined,
    saved: TransactionJson,
): TransactionJson[] | undefined {
    if (!list) return list; // Not loaded: it will come from the server when it is needed.
    const rest = list.filter((t) => t.id !== saved.id);
    const at = rest.findIndex((t) => listOrder(saved, t) < 0);
    return at === -1 ? [...rest, saved] : [...rest.slice(0, at), saved, ...rest.slice(at)];
}

/**
 * Writes the list and one transaction's entry from a write's answer. A GET that started before
 * the write would land after it and put the older state back (a processed transaction shown as
 * a draft, a deleted one back in the list), so any in-flight fetch of these entries is cancelled
 * first. If the list was still on its first load, there is nothing to patch: it is fetched again.
 */
async function writeEntries(
    queryClient: QueryClient,
    id: number,
    entry: TransactionJson | null,
    updateList: (list: TransactionJson[]) => TransactionJson[],
): Promise<void> {
    await Promise.all([
        queryClient.cancelQueries({ queryKey: transactionKeys.list, exact: true }),
        queryClient.cancelQueries({ queryKey: transactionKeys.detail(id), exact: true }),
    ]);
    if (queryClient.getQueryData(transactionKeys.list) === undefined) {
        queryClient.invalidateQueries({ queryKey: transactionKeys.list, exact: true });
    } else {
        queryClient.setQueryData<TransactionJson[]>(transactionKeys.list, (list) =>
            list ? updateList(list) : list,
        );
    }
    queryClient.setQueryData(transactionKeys.detail(id), entry);
}

/**
 * After a create, update or process: the list and the transaction's own entry take the
 * server's answer. Processing also changes balances, and a processed refund changes what is
 * left to refund on its expense; only those are refetched.
 */
export async function rememberSaved(
    queryClient: QueryClient,
    saved: TransactionJson,
    processed: boolean,
): Promise<void> {
    await writeEntries(queryClient, saved.id, saved, (list) => placeInList(list, saved)!);
    if (!processed) return;
    queryClient.invalidateQueries({ queryKey: ["balances"] });
    if (saved.type === TransactionTypeEnum.REFUND && saved.refundOfId != null) {
        queryClient.invalidateQueries({ queryKey: transactionKeys.refundable(saved.refundOfId) });
    }
}

/**
 * Loads the list again after drafts were, or may have been, created, and waits for it. Returns
 * false when it couldn't be loaded: processing is then held off until it is (R1-23-F5), and the
 * list is marked stale, so it is fetched when the server can be reached. It never waits for a
 * connection to come back.
 */
export async function reloadAfterAdding(queryClient: QueryClient): Promise<boolean> {
    // A fetch already under way may have been answered before the write.
    await queryClient.cancelQueries({ queryKey: transactionKeys.list, exact: true });
    try {
        await queryClient.fetchQuery({
            queryKey: transactionKeys.list,
            queryFn: fetchTransactions,
            networkMode: "always",
            retry: false,
            staleTime: 0,
        });
        return true;
    } catch {
        holdUntilLoaded(queryClient, transactionKeys.list);
        queryClient.invalidateQueries({ queryKey: transactionKeys.list, exact: true });
        return false;
    }
}

/** After a delete (drafts only, so no balance changes): gone from the list, and not found. */
export async function forgetDeleted(queryClient: QueryClient, id: number): Promise<void> {
    // fetchTransaction answers null for a missing transaction; the workspace shows "not found".
    await writeEntries(queryClient, id, null, (list) => list.filter((t) => t.id !== id));
    // If it was added from a recurring payment, its month is due again (R1-23).
    queryClient.invalidateQueries({ queryKey: recurringKeys.all });
}
