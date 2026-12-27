import { FC, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Checkbox,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    TextField,
    Typography,
} from "@mui/material";
import { DuePaymentJson } from "../../model/PersofiModels";
import {
    UnconfirmedAddError,
    useAddDueDrafts,
    useDuePayments,
    useSetMonthSkipped,
} from "../../hooks/useRecurringPayments";
import { usePostingActivity, whyNotAdd } from "../../hooks/postingActivity";
import { UnconfirmedDrafts } from "./UnconfirmedDrafts";
import { parseMoney, todayLocal } from "../transaction/workspace/quickExpense";

const keyOf = (due: DuePaymentJson) => `${due.recurringPaymentId} ${due.month}`;

function amountError(text: string): string | null {
    const amount = parseMoney(text);
    if (amount === null) return "Enter the amount";
    if ("error" in amount) return amount.error;
    return amount.cents > 0 ? null : "Must be more than 0";
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface DuePaymentsProps {
    /** On pages without the transactions list: links there to process the new drafts. */
    linkToTransactions?: boolean;
}

/**
 * Recurring payments that are due (R1-23), on the dashboard and the transactions page. Adding
 * them creates drafts, which change no balance. Hidden when there is nothing due and nothing to
 * say about the last action.
 */
export const DuePayments: FC<DuePaymentsProps> = ({ linkToTransactions = false }) => {
    const today = todayLocal();
    const { data, isError, error, refetch } = useDuePayments(today);
    const addDrafts = useAddDueDrafts();
    // Also set by the other page, or by one left while its request was still running.
    const activity = usePostingActivity();
    const { mutateAsync: setSkipped } = useSetMonthSkipped();

    // Kept by payment and month, so a reload after a failure keeps what was typed.
    const [amounts, setAmounts] = useState<Record<string, string>>({});
    const [deselected, setDeselected] = useState<ReadonlySet<string>>(new Set());
    const [added, setAdded] = useState<number | null>(null);
    const [skipped, setSkippedDue] = useState<DuePaymentJson | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    /** The failure was an add whose outcome wasn't known; it is out of date once it is settled. */
    const [open, setOpen] = useState(false);
    const [working, setWorking] = useState(false);
    // Set synchronously, so a second click in the same tick can't send a second request.
    const busy = useRef(false);

    const due = data ?? [];
    const amountOf = (d: DuePaymentJson) => amounts[keyOf(d)] ?? d.amount.toFixed(2);
    const chosen = due.filter((d) => d.accountActive && !deselected.has(keyOf(d)));
    const invalid = chosen.some((d) => amountError(amountOf(d)) !== null);

    const act = async (work: () => Promise<void>) => {
        if (busy.current) return; // The buttons are disabled while one runs.
        busy.current = true;
        setWorking(true);
        setAdded(null);
        setSkippedDue(null);
        setFailure(null);
        try {
            await work();
        } catch (e) {
            setFailure(reasonOf(e));
            setOpen(e instanceof UnconfirmedAddError);
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };

    const add = () =>
        act(async () => {
            const payments = chosen.map((d) => {
                const amount = parseMoney(amountOf(d));
                if (amount === null || "error" in amount) {
                    throw new Error("Correct the highlighted amounts first.");
                }
                return {
                    recurringPaymentId: d.recurringPaymentId,
                    month: d.month,
                    amount: amount.cents / 100,
                    revision: d.revision,
                };
            });
            const drafts = await addDrafts({ today, payments });
            // A month can come back (its draft is deleted): it starts from the usual amount.
            setAmounts((all) => {
                const rest = { ...all };
                chosen.forEach((d) => delete rest[keyOf(d)]);
                return rest;
            });
            setAdded(drafts.length);
        });

    const skip = (d: DuePaymentJson) =>
        act(async () => {
            await setSkipped({ id: d.recurringPaymentId, month: d.month, today });
            setSkippedDue(d);
        });

    const undoSkip = (d: DuePaymentJson) =>
        act(() => setSkipped({ id: d.recurringPaymentId, month: d.month, today: null }));

    const toggle = (d: DuePaymentJson) =>
        setDeselected((all) => {
            const next = new Set(all);
            if (!next.delete(keyOf(d))) next.add(keyOf(d));
            return next;
        });

    const unsettled = activity === "unanswered" || activity === "unconfirmed";
    const shownFailure = open && !unsettled ? null : failure;
    // The transactions page shows this itself, next to the buttons it holds back.
    // Outside the card, so it can still say how the add ended when nothing is due any more.
    const confirm = linkToTransactions && <UnconfirmedDrafts />;
    const nothingToShow =
        due.length === 0 && !isError && added === null && !skipped && !shownFailure;

    return (
        <>
            {confirm}
            {!nothingToShow && (
                <Card
                    component="section"
                    aria-label="Due payments"
                    variant="outlined"
                    sx={{ my: 3, padding: 0, borderColor: (theme) => theme.palette.divider }}
                >
                    <CardContent>
                        <Stack spacing={2}>
                            <Stack
                                direction="row"
                                justifyContent="space-between"
                                alignItems="center"
                                flexWrap="wrap"
                            >
                                <Typography variant="h5">
                                    {due.length === 0
                                        ? "No payments due"
                                        : `Due payments (${due.length})`}
                                </Typography>
                                <Button component={RouterLink} to="/recurring-payments">
                                    Manage recurring payments
                                </Button>
                            </Stack>

                            {isError && (
                                <Alert
                                    severity="error"
                                    aria-label="Due payments failed to load"
                                    action={
                                        <Button color="inherit" onClick={() => refetch()}>
                                            Retry
                                        </Button>
                                    }
                                >
                                    Couldn't load what is due: {reasonOf(error)}
                                </Alert>
                            )}
                            {shownFailure && (
                                <Alert severity="error" aria-label="Due payments failed">
                                    {shownFailure}
                                    {!unsettled && " The payments below are the ones still due."}
                                </Alert>
                            )}
                            {added !== null && (
                                <Alert
                                    severity="success"
                                    aria-label="Drafts added"
                                    action={
                                        linkToTransactions ? (
                                            <Button
                                                color="inherit"
                                                component={RouterLink}
                                                to="/transactions"
                                            >
                                                Go to transactions
                                            </Button>
                                        ) : undefined
                                    }
                                >
                                    {added === 1 ? "1 draft added." : `${added} drafts added.`}{" "}
                                    Balances change when you process {added === 1 ? "it" : "them"}.
                                </Alert>
                            )}
                            {skipped && (
                                <Alert
                                    severity="info"
                                    aria-label="Month skipped"
                                    action={
                                        <Button
                                            color="inherit"
                                            disabled={working}
                                            onClick={() => undoSkip(skipped)}
                                        >
                                            Undo
                                        </Button>
                                    }
                                >
                                    {skipped.name} skipped for {skipped.month}.
                                </Alert>
                            )}

                            {due.length > 0 && (
                                <>
                                    <Box sx={{ overflowX: "auto" }}>
                                        <Table size="small">
                                            <TableHead>
                                                <TableRow>
                                                    <TableCell padding="checkbox" />
                                                    <TableCell>Payment</TableCell>
                                                    <TableCell>Charge date</TableCell>
                                                    <TableCell>Account</TableCell>
                                                    <TableCell>Amount this month</TableCell>
                                                    <TableCell align="right">Actions</TableCell>
                                                </TableRow>
                                            </TableHead>
                                            <TableBody>
                                                {due.map((d) => {
                                                    const label = `${d.name} ${d.month}`;
                                                    const isChosen = chosen.includes(d);
                                                    const problem = isChosen
                                                        ? amountError(amountOf(d))
                                                        : null;
                                                    return (
                                                        <TableRow key={keyOf(d)}>
                                                            <TableCell padding="checkbox">
                                                                <Checkbox
                                                                    checked={isChosen}
                                                                    disabled={
                                                                        !d.accountActive || working
                                                                    }
                                                                    onChange={() => toggle(d)}
                                                                    slotProps={{
                                                                        input: {
                                                                            "aria-label": `Add ${label}`,
                                                                        },
                                                                    }}
                                                                />
                                                            </TableCell>
                                                            <TableCell>{d.name}</TableCell>
                                                            <TableCell
                                                                sx={{ whiteSpace: "nowrap" }}
                                                            >
                                                                {d.date}
                                                            </TableCell>
                                                            <TableCell>
                                                                {d.accountName}
                                                                {!d.accountActive && (
                                                                    <Typography
                                                                        variant="caption"
                                                                        color="error"
                                                                        component="div"
                                                                    >
                                                                        Can't be added: this account
                                                                        is inactive. Reactivate it,
                                                                        or edit the payment to use
                                                                        another.
                                                                    </Typography>
                                                                )}
                                                            </TableCell>
                                                            <TableCell>
                                                                <TextField
                                                                    size="small"
                                                                    value={amountOf(d)}
                                                                    disabled={
                                                                        !d.accountActive || working
                                                                    }
                                                                    onChange={(e) => {
                                                                        const value =
                                                                            e.target.value;
                                                                        setAmounts((all) => ({
                                                                            ...all,
                                                                            [keyOf(d)]: value,
                                                                        }));
                                                                    }}
                                                                    error={problem !== null}
                                                                    helperText={problem}
                                                                    sx={{ width: 140 }}
                                                                    slotProps={{
                                                                        htmlInput: {
                                                                            inputMode: "decimal",
                                                                            autoComplete: "off",
                                                                            "aria-label": `Amount of ${label}`,
                                                                        },
                                                                    }}
                                                                />
                                                            </TableCell>
                                                            <TableCell align="right">
                                                                <Button
                                                                    size="small"
                                                                    disabled={working}
                                                                    onClick={() => skip(d)}
                                                                    aria-label={`Skip ${label}`}
                                                                >
                                                                    Skip
                                                                </Button>
                                                            </TableCell>
                                                        </TableRow>
                                                    );
                                                })}
                                            </TableBody>
                                        </Table>
                                    </Box>
                                    <Stack direction="row" spacing={2} alignItems="center">
                                        <Button
                                            variant="contained"
                                            onClick={add}
                                            disabled={
                                                working ||
                                                activity !== null ||
                                                chosen.length === 0 ||
                                                invalid
                                            }
                                            sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                                        >
                                            {activity === "adding"
                                                ? "Adding…"
                                                : working
                                                  ? "Working…"
                                                  : `Add as drafts (${chosen.length})`}
                                        </Button>
                                        <Typography variant="body2" color="text.secondary">
                                            {whyNotAdd(activity) ??
                                                (chosen.length === 0
                                                    ? "Select at least one payment."
                                                    : invalid
                                                      ? "Correct the highlighted amounts first."
                                                      : "A changed amount applies to that month only.")}
                                        </Typography>
                                    </Stack>
                                </>
                            )}
                        </Stack>
                    </CardContent>
                </Card>
            )}
        </>
    );
};
