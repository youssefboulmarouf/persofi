import { useCallback, useSyncExternalStore } from "react";
import { AddRequest } from "../api/RecurringPaymentsApi";
import { QueryClient, hashKey, useQueryClient } from "@tanstack/react-query";

// Keeps adding recurring drafts and processing transactions apart (R1-23-F1). Processing a later
// transaction while an older draft is still being created would leave that draft back-dated.
//
// The state belongs to the QueryClient, not to a page, so it survives navigation: a request
// started on the dashboard still counts after moving to the transactions page.

//
// "unconfirmed" follows an add whose drafts may exist without being in the transactions list,
// because the list couldn't be loaded afterwards (R1-23-F5). It lasts until the list has been
// loaded from the server.
//
// "unanswered" is an add whose own answer was lost (R1-23-F7). The server may still be working
// on it, so a list loaded now proves nothing. Only repeating the add with its key ends it.

export type PostingActivity = "adding" | "processing";
export type PostingState = PostingActivity | "unanswered" | "unconfirmed";

/** An add whose answer was lost, kept to be repeated exactly. */
export interface UnansweredAdd {
    request: AddRequest;
    key: string;
}

interface Activities {
    adding: number;
    processing: number;
    unanswered: UnansweredAdd | null;
    unconfirmed: boolean;
    listeners: Set<() => void>;
}

const byClient = new WeakMap<QueryClient, Activities>();

function activitiesOf(queryClient: QueryClient): Activities {
    let activities = byClient.get(queryClient);
    if (!activities) {
        activities = {
            adding: 0,
            processing: 0,
            unanswered: null,
            unconfirmed: false,
            listeners: new Set(),
        };
        byClient.set(queryClient, activities);
    }
    return activities;
}

/**
 * Starts an activity and returns the function that ends it, or null when it may not start now:
 * adding excludes everything, processing waits for adding, and both wait while an add is
 * unanswered or its drafts are unconfirmed. It takes effect at once, so two clicks in the same tick
 * can't both start.
 */
export function beginPosting(
    queryClient: QueryClient,
    activity: PostingActivity,
): (() => void) | null {
    const activities = activitiesOf(queryClient);
    if (activities.unanswered || activities.unconfirmed || activities.adding > 0) return null;
    if (activity === "adding" && activities.processing > 0) return null;
    const notify = () => activities.listeners.forEach((listener) => listener());
    activities[activity]++;
    notify();
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        activities[activity]--;
        notify();
    };
}

/**
 * Drafts may exist that the list at `listKey` doesn't show. Ends when that list is next loaded
 * from the server, whoever asked for it: the retry button, a page that opens, or a reconnect.
 * Call it once no fetch from before the write is still running.
 */
export function holdUntilLoaded(queryClient: QueryClient, listKey: readonly unknown[]): void {
    const activities = activitiesOf(queryClient);
    if (activities.unconfirmed) return;
    const listHash = hashKey(listKey);
    const setUnconfirmed = (unconfirmed: boolean) => {
        activities.unconfirmed = unconfirmed;
        activities.listeners.forEach((listener) => listener());
    };
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.query.queryHash !== listHash) return;
        // `manual` is setQueryData: a saved draft put into the old list, not a new list.
        if (event.action.type !== "success" || event.action.manual) return;
        unsubscribe();
        setUnconfirmed(false);
    });
    setUnconfirmed(true);
}

/** Keeps the add whose answer was lost, or null once its outcome is known. */
export function setUnansweredAdd(queryClient: QueryClient, add: UnansweredAdd | null): void {
    const activities = activitiesOf(queryClient);
    activities.unanswered = add;
    activities.listeners.forEach((listener) => listener());
}

export const unansweredAdd = (queryClient: QueryClient) => activitiesOf(queryClient).unanswered;

function stateOf({ adding, processing, unanswered, unconfirmed }: Activities): PostingState | null {
    if (adding > 0) return "adding";
    if (unanswered) return "unanswered";
    if (unconfirmed) return "unconfirmed";
    return processing > 0 ? "processing" : null;
}

/** What holds adding or processing now, on any page; null when nothing does. */
export function usePostingActivity(): PostingState | null {
    const queryClient = useQueryClient();
    const subscribe = useCallback(
        (listener: () => void) => {
            const { listeners } = activitiesOf(queryClient);
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        [queryClient],
    );
    return useSyncExternalStore(subscribe, () => stateOf(activitiesOf(queryClient)));
}

export const ADDING_BLOCKS_PROCESSING =
    "Recurring payments are being added as drafts. Process transactions when that finishes.";
export const UNANSWERED_BLOCKS_PROCESSING =
    "The server's answer to adding recurring payments was lost. Try that again before processing.";
export const UNANSWERED_BLOCKS_ADDING = "Try the unanswered add again first.";
export const UNCONFIRMED_BLOCKS_PROCESSING =
    "Recurring payments may have been added that this list doesn't show. Refresh the transactions before processing.";
export const UNCONFIRMED_BLOCKS_ADDING = "Refresh the transactions first.";
export const PROCESSING_BLOCKS_ADDING =
    "Transactions are being processed. Add recurring payments when that finishes.";

/** Why nothing can be processed in this state; null when it can. */
export function whyNotProcess(state: PostingState | null): string | null {
    if (state === "adding") return ADDING_BLOCKS_PROCESSING;
    if (state === "unanswered") return UNANSWERED_BLOCKS_PROCESSING;
    return state === "unconfirmed" ? UNCONFIRMED_BLOCKS_PROCESSING : null;
}

/** The same, read at the moment of a click. */
export const whyNotProcessNow = (queryClient: QueryClient) =>
    whyNotProcess(stateOf(activitiesOf(queryClient)));

/** Why nothing can be added in this state, other than an add already running. */
export function whyNotAdd(state: PostingState | null): string | null {
    if (state === "unanswered") return UNANSWERED_BLOCKS_ADDING;
    if (state === "unconfirmed") return UNCONFIRMED_BLOCKS_ADDING;
    return state === "processing" ? PROCESSING_BLOCKS_ADDING : null;
}

/** The same, read at the moment of a click. */
export const whyNotAddNow = (queryClient: QueryClient) =>
    whyNotAdd(stateOf(activitiesOf(queryClient)));
