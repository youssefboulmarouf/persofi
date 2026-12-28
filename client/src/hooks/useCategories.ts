import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { REFERENCE_STALE_MS } from "./staleTimes";
import {
    fetchCategories,
    createCategory,
    updateCategory,
    deleteCategory,
    deactivateCategory,
} from "../api/CategoriesApi";

export const useCategories = () => {
    return useQuery({
        queryKey: ["categories"],
        staleTime: REFERENCE_STALE_MS,
        queryFn: fetchCategories,
    });
};

export const useAddCategory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: createCategory,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["categories"] });
        },
    });
};

export const useUpdateCategory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: updateCategory,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["categories"] });
        },
    });
};

export const useDeactivateCategory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deactivateCategory,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["categories"] });
        },
    });
};

export const useDeleteCategory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deleteCategory,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["categories"] });
        },
    });
};
