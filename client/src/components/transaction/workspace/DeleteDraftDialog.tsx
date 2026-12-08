import { FC, useEffect, useState } from "react";
import {
    Alert,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    DialogTitle,
} from "@mui/material";
import { TransactionJson } from "../../../model/PersofiModels";
import { useDeleteTransaction } from "../../../hooks/useTransactions";
import { TRANSACTION_TYPE_LABELS } from "./transactionLabels";

interface DeleteDraftDialogProps {
    /** The draft to delete; null keeps the dialog closed. */
    draft: TransactionJson | null;
    onClose: () => void;
    onDeleted: (draft: TransactionJson) => void;
}

/**
 * Asks before deleting a draft (R1-20, replacing the classic dialog's delete). Only drafts can be
 * deleted: they change no balance. A failure keeps the dialog open with the server's reason.
 */
export const DeleteDraftDialog: FC<DeleteDraftDialogProps> = ({ draft, onClose, onDeleted }) => {
    const { mutateAsync: deleteTransaction } = useDeleteTransaction();
    const [deleting, setDeleting] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    // A different draft (or reopening) starts without the last attempt's error.
    useEffect(() => setFailure(null), [draft?.id]);

    const confirm = async () => {
        if (!draft || deleting) return; // The button reads "Deleting…" while one runs.
        setDeleting(true);
        setFailure(null);
        try {
            await deleteTransaction(draft);
            onDeleted(draft);
        } catch (error) {
            setFailure(error instanceof Error ? error.message : "The draft could not be deleted.");
        } finally {
            setDeleting(false);
        }
    };

    const label = draft ? (TRANSACTION_TYPE_LABELS[draft.type] ?? draft.type) : "";
    const total = draft ? draft.grandTotal || draft.amount : 0;

    return (
        <Dialog
            open={draft !== null}
            onClose={deleting ? undefined : onClose}
            aria-labelledby="delete-draft-title"
        >
            <DialogTitle id="delete-draft-title">Delete draft #{draft?.id}?</DialogTitle>
            <DialogContent>
                <DialogContentText>
                    {label} of {total} on {String(draft?.date ?? "").slice(0, 10)}. A draft changes
                    no balance, so nothing else changes. This can't be undone.
                </DialogContentText>
                {failure && (
                    <Alert severity="error" sx={{ mt: 2 }} aria-label="Delete failed">
                        {failure}
                    </Alert>
                )}
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose} disabled={deleting}>
                    Keep it
                </Button>
                <Button color="error" variant="contained" onClick={confirm} disabled={deleting}>
                    {deleting ? "Deleting…" : "Delete draft"}
                </Button>
            </DialogActions>
        </Dialog>
    );
};
