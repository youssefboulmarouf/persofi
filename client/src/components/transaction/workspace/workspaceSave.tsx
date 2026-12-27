import { FC, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Stack, Typography } from "@mui/material";
import { TransactionJson } from "../../../model/PersofiModels";
import { ApiError, SaveMode, newIdempotencyKey } from "../../../api/TransactionsApi";
import { beginPosting, usePostingActivity, whyNotProcessNow } from "../../../hooks/postingActivity";
import { UnconfirmedDrafts } from "../../recurring/UnconfirmedDrafts";
import { useSaveTransaction } from "../../../hooks/useTransactions";

// Saving from the workspace (R1-17): Save Draft and Save & Process, one request each, with an
// Idempotency-Key per submission so a retry can never post twice.

export interface SaveFailure {
    message: string;
    /** The request field the server named (R1-09), if any. */
    field: string | null;
    code: string;
}

/** Errors the server reports without a `field`, and the request field they are about. */
const FIELD_BY_CODE: Record<string, string> = {
    // The date is before an affected account's latest balance (posting matrix §7).
    BACKDATED_TRANSACTION: "date",
};

/** Refused here, before any request: recurring payments are being added or need a refresh. */
const PROCESSING_HELD = "PROCESSING_HELD";

/** Shown on the saved transaction's page after a workspace save. */
export interface SavedState {
    saved: SaveMode;
}

/** Shown on the transactions list after a draft is deleted. */
export interface DeletedState {
    deleted: number;
}

/**
 * Save logic shared by the workspace forms.
 * - One save at a time: a ref set synchronously, so submits in the same tick can't race.
 * - One Idempotency-Key per submission: retrying the same submission (same mode, no edits since)
 *   reuses it, so a lost response can't create or post a second copy. Any edit, or switching
 *   between Draft and Process, starts a new submission and so a new key.
 * - Failures keep the form as it is and are reported as a message plus the field they name.
 * - Success opens the saved transaction: an editable draft, or the read-only processed view.
 */
export function useWorkspaceSave(draftId: number | null) {
    const navigate = useNavigate();
    const { mutateAsync } = useSaveTransaction();
    const queryClient = useQueryClient();
    const busy = useRef(false);
    const submission = useRef<{ mode: SaveMode; key: string } | null>(null);
    const [savingMode, setSavingMode] = useState<SaveMode | null>(null);
    const [failure, setFailure] = useState<SaveFailure | null>(null);

    /** Call on every change to the form: the next save is a new submission. */
    const edited = () => {
        submission.current = null;
        setFailure(null);
    };

    /** True when it saved (and is moving to the saved transaction). */
    const save = async (mode: SaveMode, transaction: TransactionJson): Promise<boolean> => {
        if (busy.current) return false;
        // A draft changes no balance, so only processing waits for recurring payments being added.
        const end = mode === "process" ? beginPosting(queryClient, "processing") : null;
        if (mode === "process" && !end) {
            const message = whyNotProcessNow(queryClient) ?? "Try again.";
            setFailure({ message, field: null, code: PROCESSING_HELD });
            return false;
        }
        busy.current = true;
        setSavingMode(mode);
        setFailure(null);
        if (submission.current?.mode !== mode) {
            submission.current = { mode, key: newIdempotencyKey() };
        }
        try {
            const saved = await mutateAsync({
                transaction: { ...transaction, id: draftId ?? 0 },
                mode,
                key: submission.current.key,
            });
            submission.current = null;
            const state: SavedState = { saved: mode };
            navigate(`/transactions/${saved.id}`, { state });
            return true;
        } catch (error) {
            const apiError =
                error instanceof ApiError
                    ? error
                    : new ApiError(
                          error instanceof Error
                              ? error.message
                              : "The transaction could not be saved.",
                          0,
                          "UNKNOWN",
                          null,
                      );
            // The key belongs to a different request now; the next attempt needs its own.
            if (apiError.code === "IDEMPOTENCY_KEY_REUSED") submission.current = null;
            setFailure({
                message: apiError.message,
                field: apiError.field ?? FIELD_BY_CODE[apiError.code] ?? null,
                code: apiError.code,
            });
            return false;
        } finally {
            end?.();
            busy.current = false;
            setSavingMode(null);
        }
    };

    return { save, savingMode, failure, edited };
}

/**
 * Why a save failed, above the buttons. The form keeps everything typed. A save held off by
 * recurring payments can be tried again once they are done, so that message then goes away.
 */
export const SaveFailureAlert: FC<{ failure: SaveFailure | null }> = ({ failure }) => {
    const free = usePostingActivity() === null;
    return (
        <>
            <UnconfirmedDrafts />
            {failure && !(free && failure.code === PROCESSING_HELD) && (
                <Alert severity="error" aria-label="Save failed">
                    {failure.message}
                </Alert>
            )}
        </>
    );
};

interface SaveActionsProps {
    savingMode: SaveMode | null;
    /** Why neither button can be used right now; shown next to them. */
    disabledReason?: string | null;
    onProcess: () => void;
}

/**
 * Save Draft (the form's submit, so Enter saves a draft: it changes no balance) and Save &
 * Process, always in this order and place. When they're disabled, the reason is next to them.
 */
export const SaveActions: FC<SaveActionsProps> = ({ savingMode, disabledReason, onProcess }) => {
    const reason = savingMode ? null : (disabledReason ?? null);
    const disabled = savingMode !== null || reason !== null;
    return (
        <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={2}
            alignItems={{ xs: "stretch", sm: "center" }}
        >
            <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
                <Button
                    type="submit"
                    variant="outlined"
                    disabled={disabled}
                    aria-describedby="save-actions-note"
                    sx={{ whiteSpace: "nowrap" }}
                >
                    {savingMode === "draft" ? "Saving…" : "Save Draft"}
                </Button>
                <Button
                    type="button"
                    variant="contained"
                    disabled={disabled}
                    onClick={onProcess}
                    aria-describedby="save-actions-note"
                    sx={{ whiteSpace: "nowrap" }}
                >
                    {savingMode === "process" ? "Processing…" : "Save & Process"}
                </Button>
            </Stack>
            <Typography
                id="save-actions-note"
                variant="body2"
                color={reason ? "warning.main" : "text.secondary"}
            >
                {reason ??
                    (savingMode
                        ? "Saving… the form stays as it is if anything goes wrong."
                        : "A draft changes no balance and stays editable. Processing updates the balances and locks the transaction.")}
            </Typography>
        </Stack>
    );
};
