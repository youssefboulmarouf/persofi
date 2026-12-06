import { FC, FormEvent, useEffect, useRef, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import {
    Alert,
    Box,
    Button,
    Grid,
    InputAdornment,
    Paper,
    Stack,
    TextField,
    Typography,
} from "@mui/material";
import LoadingComponent from "../../common/LoadingComponent";
import { TransactionJson, TransactionTypeEnum } from "../../../model/PersofiModels";
import {
    useAddTransaction,
    useRefundableAmount,
    useTransaction,
} from "../../../hooks/useTransactions";
import { useAccounts } from "../../../hooks/useAccounts";
import { useStores } from "../../../hooks/useStores";
import { usePersons } from "../../../hooks/usePersons";
import { useProducts } from "../../../hooks/useProducts";
import { amountsOf, formatCents, todayLocal } from "./quickExpense";
import {
    RefundErrors,
    RefundField,
    RefundInput,
    buildRefund,
    toCents,
    validateRefund,
} from "./otherTypes";
import { TransactionSummary } from "./TransactionSummary";

/**
 * Refund entry in the workspace (R1-16), opened from a processed expense. Shows the original
 * and how much is left to refund, caps the refund at that, and sends the money back to the
 * account the expense was paid from (posting matrix §4). Save Draft is the basic save; the
 * classic dialog's one-click refund stays on the expense page until R1-17's Save & Process.
 */
export const RefundForm: FC<{ refundOfId: number }> = ({ refundOfId }) => {
    const originalQuery = useTransaction(refundOfId);
    const original = originalQuery.data;

    if (originalQuery.isLoading)
        return <LoadingComponent message="Loading the expense to refund" />;
    if (originalQuery.error) {
        return (
            <Alert
                severity="error"
                action={
                    <Button color="inherit" onClick={() => originalQuery.refetch()}>
                        Retry
                    </Button>
                }
            >
                Couldn't load expense #{refundOfId}: {originalQuery.error.message}
            </Alert>
        );
    }
    if (!original) {
        return (
            <Alert severity="warning">
                Transaction #{refundOfId} was not found, so there is nothing to refund.
            </Alert>
        );
    }
    if (original.type !== TransactionTypeEnum.EXPENSE || !original.processed) {
        return (
            <Alert
                severity="info"
                action={
                    <Button
                        color="inherit"
                        component={RouterLink}
                        to={`/transactions/${original.id}`}
                    >
                        Open #{original.id}
                    </Button>
                }
            >
                Only a processed expense can be refunded; #{original.id} is{" "}
                {original.type !== TransactionTypeEnum.EXPENSE ? "not an expense" : "still a draft"}
                .
            </Alert>
        );
    }
    return <RefundEntry original={original} />;
};

const RefundEntry: FC<{ original: TransactionJson }> = ({ original }) => {
    const navigate = useNavigate();
    const refundable = useRefundableAmount(original.id, true);
    const { data: accounts = [] } = useAccounts();
    const { data: stores = [] } = useStores();
    const { data: persons = [] } = usePersons();
    const { data: products = [] } = useProducts();
    const remainingCents = refundable.data ? toCents(refundable.data.remaining) : null;
    const backTo =
        accounts.find((a) => a.id === original.payAccountId)?.name ??
        `account #${original.payAccountId}`;

    const { mutateAsync: addTransaction, isPending: saving } = useAddTransaction();
    const submitting = useRef(false);
    const [input, setInput] = useState<RefundInput>(() => ({
        date: todayLocal(),
        total: "",
        tax: "",
        notes: "",
    }));
    const [showErrors, setShowErrors] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const errors: RefundErrors = validateRefund(input, remainingCents);
    const shown = (field: RefundField) => (showErrors ? errors[field] : undefined);
    const { subtotalCents } = amountsOf({
        ...input,
        payAccountId: null,
        storeId: null,
        personId: null,
    });

    const refs = {
        date: useRef<HTMLInputElement>(null),
        total: useRef<HTMLInputElement>(null),
        tax: useRef<HTMLInputElement>(null),
    };
    const fieldOrder: RefundField[] = ["date", "total", "tax"];

    useEffect(() => {
        refs.total.current?.focus();
        // Only on mount.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const set = <K extends keyof RefundInput>(key: K, value: RefundInput[K]) => {
        setInput((previous) => ({ ...previous, [key]: value }));
        setSaveError(null);
    };

    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (submitting.current) return; // The button says "Saving…" while a save is in flight.
        const firstInvalid = fieldOrder.find((field) => errors[field]);
        if (firstInvalid) {
            setShowErrors(true);
            setTimeout(() => refs[firstInvalid].current?.focus());
            return;
        }
        submitting.current = true;
        try {
            const saved = await addTransaction(buildRefund(input, original));
            navigate(`/transactions/${saved.id}`);
        } catch (error) {
            submitting.current = false;
            setSaveError(error instanceof Error ? error.message : "The refund could not be saved.");
        }
    };

    return (
        <Stack spacing={3}>
            <Paper
                variant="outlined"
                sx={{ p: 2 }}
                component="section"
                aria-label={`Expense #${original.id}`}
            >
                <Typography variant="subtitle1" component="h3" gutterBottom>
                    Refunding expense #{original.id}
                </Typography>
                <TransactionSummary
                    transaction={original}
                    accounts={accounts}
                    stores={stores}
                    persons={persons}
                    products={products}
                />
            </Paper>

            {refundable.error ? (
                <Alert
                    severity="warning"
                    action={
                        <Button
                            color="inherit"
                            disabled={refundable.isFetching}
                            onClick={() => refundable.refetch()}
                        >
                            Retry
                        </Button>
                    }
                >
                    Couldn't load how much is left to refund: {refundable.error.message}. You can
                    still save; the server checks the limit.
                </Alert>
            ) : refundable.data ? (
                <Alert
                    severity={remainingCents === 0 ? "warning" : "info"}
                    aria-label="Left to refund"
                >
                    {formatCents(remainingCents!)} of{" "}
                    {formatCents(toCents(refundable.data.grandTotal))} is left to refund
                    {refundable.data.refunded > 0
                        ? ` (${formatCents(toCents(refundable.data.refunded))} already refunded)`
                        : ""}
                    . Draft refunds don't count until they are processed.
                </Alert>
            ) : (
                <Typography variant="body2" color="text.secondary">
                    Checking how much is left to refund…
                </Typography>
            )}

            <Box component="form" noValidate onSubmit={onSubmit} aria-label="Refund">
                <Grid container spacing={2}>
                    <Grid size={{ xs: 12, sm: 4 }}>
                        <TextField
                            label="Date"
                            type="date"
                            required
                            fullWidth
                            value={input.date}
                            onChange={(e) => set("date", e.target.value)}
                            inputRef={refs.date}
                            error={Boolean(shown("date"))}
                            helperText={shown("date")}
                            slotProps={{ inputLabel: { shrink: true } }}
                        />
                    </Grid>
                    <Grid size={{ xs: 12, sm: 4 }}>
                        <TextField
                            label="Refund total"
                            required
                            fullWidth
                            value={input.total}
                            onChange={(e) => set("total", e.target.value)}
                            inputRef={refs.total}
                            error={Boolean(shown("total"))}
                            helperText={
                                shown("total") ??
                                (remainingCents !== null
                                    ? `At most ${formatCents(remainingCents)}`
                                    : " ")
                            }
                            slotProps={{
                                htmlInput: { inputMode: "decimal", autoComplete: "off" },
                                input: {
                                    startAdornment: (
                                        <InputAdornment position="start">$</InputAdornment>
                                    ),
                                },
                            }}
                        />
                    </Grid>
                    <Grid
                        size={{ xs: 12, sm: 4 }}
                        sx={{ display: "flex", alignItems: "flex-start", pt: 1 }}
                    >
                        {remainingCents !== null && remainingCents > 0 && (
                            <Button onClick={() => set("total", formatCents(remainingCents))}>
                                Refund all {formatCents(remainingCents)}
                            </Button>
                        )}
                    </Grid>
                    <Grid size={{ xs: 12, sm: 4 }}>
                        <TextField
                            label="Tax"
                            fullWidth
                            value={input.tax}
                            placeholder="0.00"
                            onChange={(e) => set("tax", e.target.value)}
                            inputRef={refs.tax}
                            error={Boolean(shown("tax"))}
                            helperText={shown("tax") ?? "Included in the refund total"}
                            slotProps={{ htmlInput: { inputMode: "decimal", autoComplete: "off" } }}
                        />
                    </Grid>
                    <Grid size={{ xs: 12, sm: 4 }}>
                        <Typography variant="caption" color="text.secondary" component="div">
                            Subtotal (total − tax)
                        </Typography>
                        <Typography aria-label="Refund subtotal" sx={{ py: 1 }}>
                            {subtotalCents === null ? "—" : formatCents(subtotalCents)}
                        </Typography>
                    </Grid>
                    <Grid size={{ xs: 12, sm: 4 }}>
                        <Typography variant="caption" color="text.secondary" component="div">
                            Goes back to
                        </Typography>
                        <Typography sx={{ py: 1 }}>{backTo}</Typography>
                    </Grid>
                    <Grid size={12}>
                        <TextField
                            label="Notes"
                            fullWidth
                            multiline
                            minRows={2}
                            value={input.notes}
                            onChange={(e) => set("notes", e.target.value)}
                        />
                    </Grid>
                    {saveError && (
                        <Grid size={12}>
                            <Alert severity="error">{saveError}</Alert>
                        </Grid>
                    )}
                    <Grid size={12}>
                        <Stack direction="row" spacing={2} alignItems="center">
                            <Button
                                type="submit"
                                variant="contained"
                                disabled={saving}
                                sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                            >
                                {saving ? "Saving…" : "Save Draft"}
                            </Button>
                            <Typography variant="body2" color="text.secondary">
                                Saved as a draft refund: process it to return the money.
                            </Typography>
                        </Stack>
                    </Grid>
                </Grid>
            </Box>
        </Stack>
    );
};
