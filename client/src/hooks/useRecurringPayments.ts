import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TransactionJson } from "../model/PersofiModels";
import {
    AddRequest,
    addDueDrafts,
    deleteRecurringPayment,
    fetchDuePayments,
    fetchRecurringPayments,
    saveRecurringPayment,
    setMonthSkipped,
    setRecurringPaymentActive,
} from "../api/RecurringPaymentsApi";
import { ApiError, newIdempotencyKey } from "../api/TransactionsApi";
import { beginPosting, setUnansweredAdd, unansweredAdd, whyNotAddNow } from "./postingActivity";
import {
    recurringKeys,
    reloadAfterAdding,
    rememberSaved,
    transactionKeys,
} from "./transactionCache";
import { TRANSACTIONS_STALE_MS } from "./staleTimes";

export const useRecurringPayments = () =>
    useQuery({
        queryKey: recurringKeys.list,
        queryFn: fetchRecurringPayments,
        staleTime: TRANSACTIONS_STALE_MS,
    });

/** What is due on `today`. The dashboard and the transactions page share this entry. */
export const useDuePayments = (today: string) =>
    useQuery({
        queryKey: recurringKeys.due(today),
        queryFn: () => fetchDuePayments(today),
        staleTime: TRANSACTIONS_STALE_MS,
    });

/**
 * Every write refetches the payments and what is due, also after a failure: the answer may have
 * been lost after the server did it. Offline fails at once instead of being sent later.
 */
function useRecurringMutation<Variables, Result>(mutationFn: (v: Variables) => Promise<Result>) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn,
        networkMode: "always",
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: recurringKeys.all });
        },
    });
}

export const useSaveRecurringPayment = () => useRecurringMutation(saveRecurringPayment);
export const useDeleteRecurringPayment = () => useRecurringMutation(deleteRecurringPayment);
export const useSetRecurringPaymentActive = () => useRecurringMutation(setRecurringPaymentActive);
export const useSetMonthSkipped = () => useRecurringMutation(setMonthSkipped);

/** The server's own answer, not a lost one or one from something in between. */
const isAnswer = (error: unknown): error is ApiError =>
    error instanceof ApiError && error.status >= 400 && error.code !== "UNKNOWN";

/**
 * Whether a failed add may have left drafts the transactions list is missing, although the
 * server has finished with it: a server error can come after they were stored, and a month
 * already recorded has a draft that may come from another tab.
 */
const mayMissDrafts = (error: ApiError) =>
    error.status >= 500 || error.code === "RECURRING_MONTH_RECORDED";

/**
 * Whether the answer to a repeated add proves that the first attempt has finished. The server
 * answers about the payments only once it holds their locks, after the first attempt let go of
 * them. A lock wait that ran out (POSTING_CONFLICT) or a server error proves nothing.
 */
const provesFinished = (error: unknown) =>
    isAnswer(error) && error.status < 500 && error.code !== "POSTING_CONFLICT";

export type Confirmation =
    /** Still held off: the outcome isn't known, or the list couldn't be loaded. */
    | { done: false; error: Error | null }
    /** `drafts` when the add went through; `error` when the server refused it. */
    | { done: true; drafts: TransactionJson[] | null; error: Error | null };

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

async function confirmAdd(queryClient: QueryClient): Promise<Confirmation> {
    const add = unansweredAdd(queryClient);
    let drafts: TransactionJson[] | null = null;
    let error: Error | null = null;
    if (add) {
        try {
            drafts = await addDueDrafts(add);
        } catch (e) {
            error = asError(e);
            if (!provesFinished(e)) return { done: false, error };
        }
    }
    // Before the add is forgotten: if the list can't be loaded, that takes over holding.
    const loaded = await reloadAfterAdding(queryClient);
    setUnansweredAdd(queryClient, null);
    return loaded ? { done: true, drafts, error } : { done: false, error: null };
}

const confirming = new WeakMap<QueryClient, Promise<Confirmation>>();

/** One at a time: a second page asking meanwhile gets the same outcome. */
function confirmOnce(queryClient: QueryClient): Promise<Confirmation> {
    const running = confirming.get(queryClient);
    if (running) return running;
    const started = confirmAdd(queryClient).finally(() => {
        confirming.delete(queryClient);
        queryClient.invalidateQueries({ queryKey: recurringKeys.all });
    });
    confirming.set(queryClient, started);
    return started;
}

/** An add that is still held off after it was repeated once. */
export class UnconfirmedAddError extends Error {
    constructor(message: string) {
        super(message);
        Object.setPrototypeOf(this, UnconfirmedAddError.prototype);
    }
}

/**
 * Adds due payments as drafts. Processing is held off, on every page, from the click until the
 * transactions list holds the new drafts: "Process all drafts" must see them (R1-23-F1).
 *
 * If the answer is lost, the same request is repeated with its key, at once and then whenever
 * the user asks (useConfirmDrafts). Until that settles it, and the list has been loaded after,
 * processing stays held off (R1-23-F5, F7).
 */
export const useAddDueDrafts = () => {
    const queryClient = useQueryClient();

    const add = async (request: AddRequest): Promise<TransactionJson[]> => {
        const keyed = { request, key: newIdempotencyKey() };
        let drafts: TransactionJson[];
        try {
            drafts = await addDueDrafts(keyed);
        } catch (error) {
            if (isAnswer(error)) {
                if (mayMissDrafts(error)) await reloadAfterAdding(queryClient);
                throw error;
            }
            setUnansweredAdd(queryClient, keyed);
            const outcome = await confirmOnce(queryClient);
            if (!outcome.done)
                throw new UnconfirmedAddError((outcome.error ?? asError(error)).message);
            if (outcome.drafts) return outcome.drafts;
            throw outcome.error ?? error;
        }
        for (const draft of drafts) await rememberSaved(queryClient, draft, false);
        // Never loaded yet (or its first load was cut short): there was nothing to add to.
        if (queryClient.getQueryData(transactionKeys.list) === undefined) {
            await reloadAfterAdding(queryClient);
        }
        return drafts;
    };

    return async (request: AddRequest) => {
        const end = beginPosting(queryClient, "adding");
        if (!end) {
            throw new Error(whyNotAddNow(queryClient) ?? "Recurring payments are being added.");
        }
        try {
            return await add(request);
        } finally {
            queryClient.invalidateQueries({ queryKey: recurringKeys.all });
            end();
        }
    };
};

/** Settles an add that is held off: repeats it if it was never answered, then loads the list. */
export const useConfirmDrafts = () => {
    const queryClient = useQueryClient();
    return () => confirmOnce(queryClient);
};
