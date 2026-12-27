import { DuePaymentJson, RecurringPaymentJson, TransactionJson } from "../model/PersofiModels";
import { ApiError } from "./TransactionsApi";

// Recurring monthly payments (R1-23). `today` is always the user's local day (YYYY-MM-DD): the
// server decides what is due, but it may run in another time zone.

/** What the user sets; `active` changes only through pause and resume. */
export type RecurringPaymentInput = Omit<RecurringPaymentJson, "id" | "active" | "skippedMonths">;

export interface DueSelection {
    recurringPaymentId: number;
    month: string;
    amount: number;
    /** From the due list; the server refuses if the payment was changed since. */
    revision: string;
}

async function send<T>(
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
): Promise<T> {
    let res: Response;
    try {
        res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/recurring-payments${path}`, {
            method,
            headers:
                body === undefined ? headers : { "Content-Type": "application/json", ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new ApiError("The server didn't answer.", 0, "NETWORK", null);
    }
    if (!res.ok) {
        const error = await res.json().catch(() => null);
        throw new ApiError(
            error?.message ?? `The server answered ${res.status}.`,
            res.status,
            error?.code ?? "UNKNOWN",
            error?.field ?? null,
        );
    }
    return res.status === 204 ? (undefined as T) : res.json();
}

export const fetchRecurringPayments = () => send<RecurringPaymentJson[]>("");

export const fetchDuePayments = (today: string) =>
    send<DuePaymentJson[]>(`/due?today=${encodeURIComponent(today)}`);

/** Creates the payment, or replaces it when `id` is given. */
export const saveRecurringPayment = ({
    id,
    input,
}: {
    id: number | null;
    input: RecurringPaymentInput;
}) =>
    id === null
        ? send<RecurringPaymentJson>("", "POST", input)
        : send<RecurringPaymentJson>(`/${id}`, "PUT", input);

export const deleteRecurringPayment = (id: number) => send<void>(`/${id}`, "DELETE");

export const setRecurringPaymentActive = ({
    id,
    active,
    today,
}: {
    id: number;
    active: boolean;
    today: string;
}) => send<RecurringPaymentJson>(`/${id}/${active ? "resume" : "pause"}`, "POST", { today });

export interface AddRequest {
    today: string;
    payments: DueSelection[];
}

/**
 * Creates one draft per selection, all or none. Repeating the same request with its key never
 * adds anything twice: it waits for the first attempt to finish and answers with its drafts.
 */
export const addDueDrafts = ({ request, key }: { request: AddRequest; key: string }) =>
    send<TransactionJson[]>("/due/drafts", "POST", request, { "Idempotency-Key": key });

/** `today` null undoes the skip. */
export const setMonthSkipped = ({
    id,
    month,
    today,
}: {
    id: number;
    month: string;
    today: string | null;
}) =>
    today === null
        ? send<void>(`/${id}/skips/${month}`, "DELETE")
        : send<void>(`/${id}/skips/${month}`, "PUT", { today });
