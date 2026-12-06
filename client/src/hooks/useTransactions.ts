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

export const useTransactions = () => {
    return useQuery({
        queryKey: ["transactions"],
        queryFn: fetchTransactions,
    });
};

/** One transaction for the workspace; `id` null means a new transaction, so nothing is fetched. */
export const useTransaction = (id: number | null) => {
    return useQuery({
        queryKey: ["transactions", id],
        queryFn: () => fetchTransaction(id as number),
        enabled: id !== null,
    });
};

export const useRefundableAmount = (transactionId: number, enabled: boolean) => {
    return useQuery({
        queryKey: ["transactions", transactionId, "refundable"],
        queryFn: () => fetchRefundableAmount(transactionId),
        enabled,
    });
};

export const useAddTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: createTransaction,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["transactions"] });
        },
    });
};

export const useUpdateTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: updateTransaction,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["transactions"] });
        },
    });
};

export const useDeleteTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deleteTransaction,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["transactions"] });
        },
    });
};

export const useProcessTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: processTransaction,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["transactions"] });
            queryClient.invalidateQueries({ queryKey: ["balances"] });
        },
    });
};

/** Save Draft or Save & Process from the workspace (R1-17). Processing changes balances. */
export const useSaveTransaction = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: saveTransaction,
        onSuccess: (_saved, { mode }) => {
            queryClient.invalidateQueries({ queryKey: ["transactions"] });
            if (mode === "process") queryClient.invalidateQueries({ queryKey: ["balances"] });
        },
    });
};
