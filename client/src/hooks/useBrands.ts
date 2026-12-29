import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { REFERENCE_STALE_MS } from "./staleTimes";
import {
    fetchBrands,
    createBrand,
    updateBrand,
    deleteBrand,
    deactivateBrand,
} from "../api/BrandsApi";

export const useBrands = () => {
    return useQuery({
        queryKey: ["brands"],
        staleTime: REFERENCE_STALE_MS,
        queryFn: fetchBrands,
    });
};

export const useAddBrand = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: createBrand,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["brands"] });
        },
    });
};

export const useUpdateBrand = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: updateBrand,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["brands"] });
        },
    });
};

export const useDeleteBrand = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deleteBrand,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["brands"] });
        },
    });
};

export const useDeactivateBrand = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: deactivateBrand,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["brands"] });
        },
    });
};
