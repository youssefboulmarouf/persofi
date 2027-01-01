import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { REFERENCE_STALE_MS } from "./staleTimes";
import {
    fetchAccounts,
    createAccount,
    updateAccount,
    deleteAccount,
    deactivateAccount,
} from "../api/AccountsApi";
import { recurringKeys, transactionKeys } from "./transactionCache";
import { AccountJson } from "../model/PersofiModels";

export const useAccounts = () => {
    return useQuery({
        queryKey: ["accounts"],
        staleTime: REFERENCE_STALE_MS,
        queryFn: fetchAccounts,
    });
};

export const useAddAccount = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: createAccount,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["accounts"] });
        },
    });
};

export const useUpdateAccount = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: updateAccount,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["accounts"] });
            // What is due carries the account's name and whether it is active.
            queryClient.invalidateQueries({ queryKey: recurringKeys.allDue });
        },
    });
};

export const useDeactivateAccount = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deactivateAccount,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["accounts"] });
            // What is due carries whether the account is active.
            queryClient.invalidateQueries({ queryKey: recurringKeys.allDue });
        },
    });
};

export const useDeleteAccount = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deleteAccount,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["accounts"] });
            // Its starting balance is deleted with it.
            queryClient.invalidateQueries({ queryKey: ["balances"] });
            queryClient.invalidateQueries({ queryKey: transactionKeys.list, exact: true });
        },
    });
};
