import { ProductJson, ProductVariantInput, ProductVariantJson } from "../model/PersofiModels";
import { apiFailure } from "./apiFailure";

export const fetchProducts = async (): Promise<ProductJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/products`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch products");
    }
    return res.json();
};

export const createProduct = async (product: ProductJson): Promise<ProductJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(product),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The product couldn't be saved.");
    }
    return res.json();
};

export const updateProduct = async (product: ProductJson): Promise<ProductJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(product),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The product couldn't be saved.");
    }
    return res.json();
};

/** Changes only whether it is active, so edits made elsewhere since it was loaded stay. */
export const deactivateProduct = async (id: number): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/products/${id}/deactivate`, {
        method: "PUT",
    });
    if (!res.ok) throw await apiFailure(res, "The product couldn't be deactivated.");
};

export const deleteProduct = async (product: ProductJson): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/products/${product.id}`, {
        method: "DELETE",
    });
    if (!res.ok) {
        throw await apiFailure(res, "The product couldn't be deleted.");
    }
};

// Variants
export const fetchVariants = async (): Promise<ProductVariantJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/variants`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch products");
    }
    return res.json();
};

export const createProductVariant = async (
    variant: ProductVariantInput,
): Promise<ProductVariantJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/variants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(variant),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The variant couldn't be saved.");
    }
    return res.json();
};

export const updateProductVariant = async (
    variant: ProductVariantInput,
): Promise<ProductVariantJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/variants/${variant.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(variant),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The variant couldn't be saved.");
    }
    return res.json();
};

/** Changes only whether it is active, so edits made elsewhere since it was loaded stay. */
export const deactivateProductVariant = async (id: number): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/variants/${id}/deactivate`, {
        method: "PUT",
    });
    if (!res.ok) throw await apiFailure(res, "The variant couldn't be deactivated.");
};

export const deleteProductVariant = async (variant: ProductVariantJson): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/variants/${variant.id}`, {
        method: "DELETE",
    });
    if (!res.ok) {
        throw await apiFailure(res, "The variant couldn't be deleted.");
    }
};
