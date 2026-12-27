import { FC, useState } from "react";
import { Alert, Button } from "@mui/material";
import { usePostingActivity } from "../../hooks/postingActivity";
import { Confirmation, useConfirmDrafts } from "../../hooks/useRecurringPayments";
import { ApiError } from "../../api/TransactionsApi";

/** The add went through, but one of its drafts was deleted before it was confirmed (R1-23-F8). */
const draftsDeleted = (error: Error | null) =>
    error instanceof ApiError && error.code === "RECURRING_DRAFTS_DELETED";

/**
 * Shown while an add of recurring payments isn't settled: its answer was lost (R1-23-F7), or the
 * transactions couldn't be loaded after it (R1-23-F5). Says why nothing can be processed, settles
 * it, and then says how the add ended.
 */
export const UnconfirmedDrafts: FC = () => {
    const state = usePostingActivity();
    const confirm = useConfirmDrafts();
    const [working, setWorking] = useState(false);
    const [last, setLast] = useState<Confirmation | null>(null);

    const retry = async () => {
        setWorking(true);
        setLast(null);
        setLast(await confirm());
        setWorking(false);
    };

    const unanswered = state === "unanswered";
    if (!unanswered && state !== "unconfirmed") {
        if (!last?.done || (!last.drafts && !last.error)) return null;
        const deleted = draftsDeleted(last.error);
        return (
            <Alert
                severity={last.drafts ? "success" : deleted ? "warning" : "error"}
                aria-label="Recurring payments settled"
                sx={{ mt: 2 }}
                onClose={() => setLast(null)}
            >
                {last.drafts
                    ? "The recurring payments are added as drafts."
                    : deleted
                      ? last.error?.message
                      : `The recurring payments weren't added: ${last.error?.message}`}
            </Alert>
        );
    }
    return (
        <Alert
            severity="warning"
            aria-label={unanswered ? "Add not confirmed" : "Transactions need a refresh"}
            sx={{ mt: 2 }}
            action={
                <Button
                    color="inherit"
                    disabled={working}
                    onClick={retry}
                    sx={{ whiteSpace: "nowrap" }}
                >
                    {working ? "Checking…" : unanswered ? "Try again" : "Refresh transactions"}
                </Button>
            }
        >
            {unanswered ? (
                <>
                    {last && !last.done && `Still not confirmed: ${last.error?.message} `}
                    The server's answer to adding recurring payments was lost, so they may or may
                    not be added. Nothing can be processed until that is settled, because those
                    drafts may be older. Trying again never adds them twice.
                </>
            ) : (
                <>
                    {last && !last.done && "The transactions still couldn't be loaded. "}
                    Recurring payments may have been added as drafts, but the transactions couldn't
                    be loaded to check. Nothing can be processed until they are, because those
                    drafts may be older.
                </>
            )}
        </Alert>
    );
};
