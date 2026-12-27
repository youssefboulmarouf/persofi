import { FC, useEffect, useRef, useState } from "react";
import {
    Alert,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    DialogTitle,
    LinearProgress,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { beginPosting, whyNotProcessNow } from "../../hooks/postingActivity";
import { AccountJson, TransactionJson } from "../../model/PersofiModels";
import { ApiError, newIdempotencyKey } from "../../api/TransactionsApi";
import {
    useProcessTransaction,
    useRefreshAfterFailure,
    useStoredOutcome,
} from "../../hooks/useTransactions";
import { DraftBatch, dayText } from "./draftBatch";
import { TRANSACTION_TYPE_LABELS } from "./workspace/transactionLabels";

export interface BatchResult {
    processed: number;
    total: number;
    /**
     * The draft the run stopped at, and why; null when every draft was processed. `uncertain`
     * when the answer was lost and the server couldn't be asked what happened, so the draft may
     * have been processed although it isn't counted.
     */
    failure: { id: number; reason: string; uncertain: boolean } | null;
}

/** No answer, an unreadable one, or a server error: the draft may have been processed anyway. */
const answerWasLost = (error: unknown): boolean =>
    !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

interface ProcessDraftsDialogProps {
    /** Fixed when the dialog opens, so what runs is what the user confirmed. */
    batch: DraftBatch;
    accounts: AccountJson[];
    /** One Idempotency-Key per draft, kept by the page so a later run reuses them. */
    keys: Map<number, string>;
    onClose: () => void;
    onFinished: (result: BatchResult) => void;
}

/**
 * Confirms, then processes the drafts one at a time, oldest first (R1-22). It stops at the first
 * failure: going on could post a later transaction on the same account, which would make the
 * failed draft back-dated. The dialog can't be closed while it runs, which also keeps the list's
 * own process and delete buttons out of reach.
 */
export const ProcessDraftsDialog: FC<ProcessDraftsDialogProps> = ({
    batch,
    accounts,
    keys,
    onClose,
    onFinished,
}) => {
    const { mutateAsync: processTx } = useProcessTransaction();
    const refreshAfterFailure = useRefreshAfterFailure();
    const storedOutcome = useStoredOutcome();
    const queryClient = useQueryClient();
    const [blocked, setBlocked] = useState<string | null>(null);
    const { ready, future } = batch;
    /** Position of the draft being processed; null before the run. */
    const [current, setCurrent] = useState<number | null>(null);
    // Set synchronously, so a second click in the same tick can't start another run.
    const running = useRef(false);
    // Leaving the page (browser Back) stops the run after the draft in flight.
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const run = async () => {
        if (running.current) return; // The button reads "Processing…" while one runs.
        // Held for the whole run, also between drafts, and on every page.
        const end = beginPosting(queryClient, "processing");
        if (!end) {
            setBlocked(whyNotProcessNow(queryClient));
            return;
        }
        running.current = true;
        setBlocked(null);
        try {
            await processAll();
        } finally {
            end();
        }
    };

    const processAll = async () => {
        let processed = 0;
        let failure: BatchResult["failure"] = null;
        for (const draft of ready) {
            if (!mounted.current) return; // The page is gone; the rest stay drafts.
            setCurrent(processed);
            const key = keys.get(draft.id) ?? newIdempotencyKey();
            keys.set(draft.id, key);
            try {
                await processTx({ transaction: draft, key });
                keys.delete(draft.id);
                processed++;
            } catch (error) {
                const outcome = answerWasLost(error) ? await storedOutcome(draft.id) : "draft";
                if (outcome === "processed") {
                    // Only the answer was lost: it counts, and the run goes on.
                    keys.delete(draft.id);
                    processed++;
                    continue;
                }
                failure = {
                    id: draft.id,
                    reason: error instanceof Error ? error.message : String(error),
                    uncertain: outcome === "unknown",
                };
                // Show what is stored: the draft may have been changed or processed elsewhere.
                refreshAfterFailure();
                break;
            }
        }
        onFinished({ processed, total: ready.length, failure });
    };

    const describe = (draft: TransactionJson) =>
        draft.notes || TRANSACTION_TYPE_LABELS[draft.type] || draft.type;
    const accountOf = (draft: TransactionJson) => {
        const id = draft.payAccountId ?? draft.counterpartyAccountId;
        return accounts.find((a) => a.id === id)?.name ?? "-";
    };
    const isRunning = current !== null;

    return (
        <Dialog
            open
            onClose={isRunning ? undefined : onClose}
            aria-labelledby="process-drafts-title"
            maxWidth="sm"
            fullWidth
        >
            <DialogTitle id="process-drafts-title">
                Process {ready.length === 1 ? "1 draft" : `${ready.length} drafts`}?
            </DialogTitle>
            <DialogContent>
                <DialogContentText>
                    They are processed in this order, oldest first, including drafts the list's
                    filters hide. Processed transactions can't be edited or deleted. If one fails,
                    the ones after it stay drafts.
                </DialogContentText>
                {future > 0 && (
                    <Alert severity="info" sx={{ mt: 2 }} aria-label="Future drafts">
                        {future === 1
                            ? "1 draft dated after today is left out."
                            : `${future} drafts dated after today are left out.`}
                    </Alert>
                )}
                <Table size="small" sx={{ mt: 2 }} aria-label="Drafts to process">
                    <TableHead>
                        <TableRow>
                            <TableCell>Date</TableCell>
                            <TableCell>Description</TableCell>
                            <TableCell>Account</TableCell>
                            <TableCell align="right">Amount</TableCell>
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {ready.map((draft, index) => (
                            <TableRow key={draft.id} selected={index === current}>
                                <TableCell sx={{ whiteSpace: "nowrap" }}>
                                    {dayText(draft)}
                                </TableCell>
                                <TableCell>
                                    #{draft.id} {describe(draft)}
                                </TableCell>
                                <TableCell>{accountOf(draft)}</TableCell>
                                <TableCell align="right">
                                    {(draft.grandTotal || draft.amount).toFixed(2)}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </DialogContent>
            {blocked && (
                <Alert severity="warning" aria-label="Batch blocked" sx={{ mx: 3 }}>
                    {blocked}
                </Alert>
            )}
            {isRunning && (
                <Alert severity="info" aria-label="Batch progress" sx={{ mx: 3 }}>
                    Processing {current + 1} of {ready.length}: draft #{ready[current].id}…
                    <LinearProgress
                        variant="determinate"
                        value={(current / ready.length) * 100}
                        aria-label="Drafts processed"
                        sx={{ mt: 1 }}
                    />
                </Alert>
            )}
            <DialogActions>
                <Button onClick={onClose} disabled={isRunning}>
                    Cancel
                </Button>
                <Button variant="contained" onClick={run} disabled={isRunning}>
                    {isRunning ? "Processing…" : "Process all"}
                </Button>
            </DialogActions>
        </Dialog>
    );
};
