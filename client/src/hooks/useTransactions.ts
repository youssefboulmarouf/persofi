import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
    fetchTransactions,
    fetchTransaction,
    createTransaction,
    updateTransaction,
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

export const useUpdateTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: updateTransaction,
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
        onSuccess: (saved) => rememberSaved(queryClient, saved, true),
    });
};

/** Save Draft or Save & Process from the workspace (R1-17). Processing changes balances. */
export const useSaveTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: saveTransaction,
        onSuccess: (saved, { mode }) => rememberSaved(queryClient, saved, mode === "process"),
    });
};
