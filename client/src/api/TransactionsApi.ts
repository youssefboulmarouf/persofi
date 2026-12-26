import { TransactionJson } from "../model/PersofiModels";

// Prefer the server's explanation (e.g. a refund over the remaining amount) to a generic message.
const apiError = async (res: Response, fallback: string): Promise<Error> => {
    const body = await res.json().catch(() => null);
    return new Error(body?.message ?? fallback);
};

export const fetchTransactions = async (): Promise<TransactionJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/transactions`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch transactions");
    }
    return res.json();
};

/** One transaction, or null when no transaction has that id. */
export const fetchTransaction = async (id: number): Promise<TransactionJson | null> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/transactions/${id}`);
    if (res.status === 404) {
        return null;
    }
    if (!res.ok) {
        throw await apiError(res, "Failed to load the transaction");
    }
    return res.json();
};

export const createTransaction = async (
    transactionJson: TransactionJson,
): Promise<TransactionJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/transactions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(transactionJson),
    });
    if (!res.ok) {
        console.log(res);
        throw await apiError(res, "Failed to create transaction");
    }
    return res.json();
};

export const deleteTransaction = async (transactionJson: TransactionJson): Promise<void> => {
    const res = await fetch(
        `${process.env.REACT_APP_API_BASE_URL}/api/transactions/${transactionJson.id}`,
        {
            method: "DELETE",
        },
    );
    if (!res.ok) {
        // e.g. 409 TRANSACTION_PROCESSED: say why, not just that it failed.
        throw await apiError(res, "Failed to delete transaction");
    }
};

/**
 * Processes a stored draft; answers with the stored, now processed, transaction. The server
 * compares `transaction` with what is stored and refuses (409 TRANSACTION_CHANGED) if the draft
 * was edited since it was shown. With a `key`, repeating a request whose answer was lost returns
 * the processed transaction instead of a 409.
 */
export const processTransaction = async ({
    transaction,
    key,
}: {
    transaction: TransactionJson;
    key?: string;
}): Promise<TransactionJson> => {
    let res: Response;
    try {
        res = await fetch(
            `${process.env.REACT_APP_API_BASE_URL}/api/transactions/${transaction.id}/process`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(key ? { "Idempotency-Key": key } : {}),
                },
                body: JSON.stringify({ expected: transaction }),
            },
        );
    } catch {
        throw new ApiError(
            "The server didn't answer. Check the connection and try again: a transaction is never processed twice.",
            0,
            "NETWORK",
            null,
        );
    }
    if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ApiError(
            body?.message ?? `The server answered ${res.status}.`,
            res.status,
            body?.code ?? "UNKNOWN",
            body?.field ?? null,
        );
    }
    return res.json();
};

export interface RefundableAmountJson {
    transactionId: number;
    grandTotal: number;
    refunded: number;
    remaining: number;
}

export const fetchRefundableAmount = async (
    transactionId: number,
): Promise<RefundableAmountJson> => {
    const res = await fetch(
        `${process.env.REACT_APP_API_BASE_URL}/api/transactions/${transactionId}/refundable`,
    );
    if (!res.ok) {
        console.log(res);
        throw await apiError(res, "Failed to fetch refundable amount");
    }
    return res.json();
};

/** A failed workspace save: the server's error contract (R1-09), or a network failure. */
export class ApiError extends Error {
    constructor(
        message: string,
        /** HTTP status; 0 when the server couldn't be reached. */
        readonly status: number,
        /** Stable machine-readable reason, e.g. REFUND_EXCEEDS_REMAINING or NETWORK. */
        readonly code: string,
        /** The request field the error is about, when the server names one. */
        readonly field: string | null,
    ) {
        super(message);
        this.name = "ApiError";
    }
}

export type SaveMode = "draft" | "process";

/**
 * Workspace save (R1-17), always one request carrying an Idempotency-Key:
 * - Save Draft: POST /api/transactions (new) or PUT /api/transactions/:id (existing draft).
 * - Save & Process: POST /api/transactions/process (new) or PUT /api/transactions/:id/process.
 * A replay of an earlier success answers 200 with the stored transaction, which counts as success.
 */
export const saveTransaction = async ({
    transaction,
    mode,
    key,
}: {
    transaction: TransactionJson;
    mode: SaveMode;
    key: string;
}): Promise<TransactionJson> => {
    const base = `${process.env.REACT_APP_API_BASE_URL}/api/transactions`;
    const existing = transaction.id > 0;
    const url =
        (existing ? `${base}/${transaction.id}` : base) + (mode === "process" ? "/process" : "");
    let res: Response;
    try {
        res = await fetch(url, {
            method: existing ? "PUT" : "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": key },
            body: JSON.stringify(transaction),
        });
    } catch {
        throw new ApiError(
            "Couldn't reach the server. Nothing was lost: check the connection and save again.",
            0,
            "NETWORK",
            null,
        );
    }
    if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ApiError(
            body?.message ?? `The server answered ${res.status}.`,
            res.status,
            body?.code ?? "UNKNOWN",
            body?.field ?? null,
        );
    }
    return res.json();
};

/** A new Idempotency-Key: 1-64 characters of letters, digits, '.', '_', ':' or '-'. */
export function newIdempotencyKey(): string {
    const random = globalThis.crypto?.randomUUID?.();
    if (random) return random;
    // Older or test environments: time plus randomness is unique enough for one user.
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
