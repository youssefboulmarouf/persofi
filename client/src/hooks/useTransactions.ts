import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
    fetchTransactions,
    fetchTransaction,
    createTransaction,
    deleteTransaction,
    processTransaction,
    fetchRefundableAmount,
    saveTransaction,
} from "../api/TransactionsApi";
import { forgetDeleted, rememberSaved, transactionKeys } from "./transactionCache";
import { TRANSACTIONS_STALE_MS } from "./staleTimes";

export const useTransactions = () => {
    return useQuery({
        queryKey: transactionKeys.list,
        queryFn: fetchTransactions,
        staleTime: TRANSACTIONS_STALE_MS,
    });
};

/** One transaction for the workspace; `id` null means a new transaction, so nothing is fetched. */
export const useTransaction = (id: number | null) => {
    return useQuery({
        queryKey: transactionKeys.detail(id ?? 0),
        queryFn: () => fetchTransaction(id as number),
        enabled: id !== null,
        staleTime: TRANSACTIONS_STALE_MS,
    });
};

export const useRefundableAmount = (transactionId: number, enabled: boolean) => {
    return useQuery({
        queryKey: transactionKeys.refundable(transactionId),
        queryFn: () => fetchRefundableAmount(transactionId),
        enabled,
        staleTime: TRANSACTIONS_STALE_MS,
    });
};

export const useAddTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: createTransaction,
        onSuccess: (saved) => rememberSaved(queryClient, saved, false),
    });
};

export const useDeleteTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deleteTransaction,
        onSuccess: (_none, deleted) => forgetDeleted(queryClient, deleted.id),
    });
};

export const useProcessTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: processTransaction,
        // The default pauses the request while the browser is offline and sends it on
        // reconnect. Processing must fail at once instead: it is final, so it never runs later
        // on its own, and the user isn't left waiting.
        networkMode: "always",
        onSuccess: (saved) => rememberSaved(queryClient, saved, true),
    });
};

export type StoredOutcome = "processed" | "draft" | "unknown";

/**
 * What became of a process request whose answer was lost: asks the server for the transaction.
 * If it was processed, the caches take it as if the answer had arrived.
 */
export const useStoredOutcome = () => {
    const queryClient = useQueryClient();
    return async (id: number): Promise<StoredOutcome> => {
        try {
            const stored = await fetchTransaction(id);
            if (!stored) return "unknown";
            if (!stored.processed) return "draft";
            await rememberSaved(queryClient, stored, true);
            return "processed";
        } catch {
            return "unknown"; // The caller tells the user the outcome isn't known.
        }
    };
};

/**
 * Refetches transactions and balances. For a failed process request: its answer may have been
 * lost after the server posted the transaction, so the caches can't be trusted.
 */
export const useRefreshAfterFailure = () => {
    const queryClient = useQueryClient();
    return () => {
        queryClient.invalidateQueries({ queryKey: transactionKeys.list });
        queryClient.invalidateQueries({ queryKey: ["balances"] });
    };
};

/** Save Draft or Save & Process from the workspace (R1-17). Processing changes balances. */
export const useSaveTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: saveTransaction,
        onSuccess: (saved, { mode }) => rememberSaved(queryClient, saved, mode === "process"),
    });
};
