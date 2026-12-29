import { StoreJson } from "../model/PersofiModels";
import { apiFailure } from "./apiFailure";

export const fetchStores = async (): Promise<StoreJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/stores`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch stores");
    }
    return res.json();
};

export const createStore = async (storeJson: StoreJson): Promise<StoreJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/stores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(storeJson),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The store couldn't be saved.");
    }
    return res.json();
};

export const updateStore = async (storeJson: StoreJson): Promise<StoreJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/stores/${storeJson.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(storeJson),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The store couldn't be saved.");
    }
    return res.json();
};

/** Changes only whether it is active, so edits made elsewhere since it was loaded stay. */
export const deactivateStore = async (id: number): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/stores/${id}/deactivate`, {
        method: "PUT",
    });
    if (!res.ok) throw await apiFailure(res, "The store couldn't be deactivated.");
};

export const deleteStore = async (storeJson: StoreJson): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/stores/${storeJson.id}`, {
        method: "DELETE",
    });
    if (!res.ok) {
        throw await apiFailure(res, "The store couldn't be deleted.");
    }
};
