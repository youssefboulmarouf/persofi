import { AccountJson } from "../model/PersofiModels";
import { apiFailure } from "./apiFailure";
import { ApiError } from "./TransactionsApi";

export const fetchAccounts = async (): Promise<AccountJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/accounts`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch account");
    }
    return res.json();
};

export const createAccount = async (accountJson: AccountJson): Promise<AccountJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountJson),
    });
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to create account");
    }
    return res.json();
};

export const updateAccount = async (accountJson: AccountJson): Promise<AccountJson> => {
    const res = await fetch(
        `${process.env.REACT_APP_API_BASE_URL}/api/accounts/${accountJson.id}`,
        {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(accountJson),
        },
    );
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to update account");
    }
    return res.json();
};

/** Changes only whether it is active, so edits made elsewhere since it was loaded stay. */
export const deactivateAccount = async (id: number): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/accounts/${id}/deactivate`, {
        method: "PUT",
    });
    if (!res.ok) throw await apiFailure(res, "The account couldn't be deactivated.");
};

export const deleteAccount = async (accountJson: AccountJson): Promise<void> => {
    const res = await fetch(
        `${process.env.REACT_APP_API_BASE_URL}/api/accounts/${accountJson.id}`,
        {
            method: "DELETE",
        },
    );
    if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ApiError(
            body?.message ?? "The account couldn't be deleted.",
            res.status,
            body?.code ?? "UNKNOWN",
            null,
        );
    }
};
