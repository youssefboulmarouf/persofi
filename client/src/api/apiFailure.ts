import { ApiError } from "./TransactionsApi";

/** The error for a refused request: the server's reason, or `fallback` when it broke. */
export const apiFailure = async (res: Response, fallback: string): Promise<ApiError> => {
    const body = await res.json().catch(() => null);
    // A 5xx message is about the server's internals and doesn't help the user.
    const message = res.status < 500 && body?.message ? body.message : fallback;
    return new ApiError(message, res.status, body?.code ?? "UNKNOWN", body?.field ?? null);
};
