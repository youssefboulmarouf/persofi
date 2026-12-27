import { FC, useRef, useState } from "react";
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Chip,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    DialogTitle,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Typography,
} from "@mui/material";
import Breadcrumb from "../common/Breadcrumb";
import LoadingComponent from "../common/LoadingComponent";
import { RecurringPaymentJson } from "../../model/PersofiModels";
import { useAccounts } from "../../hooks/useAccounts";
import {
    useDeleteRecurringPayment,
    useRecurringPayments,
    useSetMonthSkipped,
    useSetRecurringPaymentActive,
} from "../../hooks/useRecurringPayments";
import { todayLocal } from "../transaction/workspace/quickExpense";
import { RecurringPaymentDialog } from "./RecurringPaymentDialog";

const bCrumb = [{ to: "/", title: "Home" }, { title: "Recurring payments" }];

/** Monthly payments, e.g. memberships (R1-23). What is due shows on the transactions page. */
export const RecurringPayments: FC = () => {
    const { data, isLoading, isError, error, refetch } = useRecurringPayments();
    const { data: accounts } = useAccounts();
    const { mutateAsync: setActive } = useSetRecurringPaymentActive();
    const { mutateAsync: setSkipped } = useSetMonthSkipped();
    const { mutateAsync: remove } = useDeleteRecurringPayment();

    const [editing, setEditing] = useState<RecurringPaymentJson | "new" | null>(null);
    const [deleting, setDeleting] = useState<RecurringPaymentJson | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [working, setWorking] = useState(false);
    const busy = useRef(false);

    /** Runs one action; `done` says what happened. True when it worked. */
    const act = async (work: () => Promise<unknown>, done: string): Promise<void> => {
        if (busy.current) return; // The buttons are disabled while one runs.
        busy.current = true;
        setWorking(true);
        setMessage(null);
        setFailure(null);
        try {
            await work();
            setMessage(done);
        } catch (e) {
            setFailure(e instanceof Error ? e.message : String(e));
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };

    const togglePause = (p: RecurringPaymentJson) =>
        act(
            () => setActive({ id: p.id, active: !p.active, today: todayLocal() }),
            p.active
                ? `${p.name} paused. Months that pass while it is paused won't come due.`
                : `${p.name} resumed from this month. Earlier months won't come due.`,
        );

    const payments = data ?? [];

    return (
        <>
            <Breadcrumb title="Recurring payments" items={bCrumb} />
            <Card
                variant="outlined"
                sx={{ mt: 3, padding: 0, borderColor: (theme) => theme.palette.divider }}
            >
                <CardContent>
                    <Stack spacing={2}>
                        <Stack
                            direction="row"
                            justifyContent="space-between"
                            alignItems="center"
                            spacing={2}
                        >
                            <Typography color="text.secondary">
                                Payments you make every month. When one is due, add it as a draft
                                from the dashboard or the transactions page.
                            </Typography>
                            <Button
                                variant="contained"
                                onClick={() => setEditing("new")}
                                sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                            >
                                Add payment
                            </Button>
                        </Stack>
                        {message && (
                            <Alert
                                severity="success"
                                aria-label="Done"
                                onClose={() => setMessage(null)}
                            >
                                {message}
                            </Alert>
                        )}
                        {failure && (
                            <Alert
                                severity="error"
                                aria-label="Action failed"
                                onClose={() => setFailure(null)}
                            >
                                {failure}
                            </Alert>
                        )}
                        {isError && (
                            <Alert
                                severity="error"
                                action={
                                    <Button color="inherit" onClick={() => refetch()}>
                                        Retry
                                    </Button>
                                }
                            >
                                Couldn't load the recurring payments:{" "}
                                {error instanceof Error ? error.message : String(error)}
                            </Alert>
                        )}
                        {isLoading && <LoadingComponent message="Loading recurring payments" />}
                        {data && payments.length === 0 && (
                            <Typography>No recurring payments yet.</Typography>
                        )}
                        {payments.length > 0 && (
                            <Box sx={{ overflowX: "auto" }}>
                                <Table>
                                    <TableHead>
                                        <TableRow>
                                            <TableCell>Name</TableCell>
                                            <TableCell>Usual amount</TableCell>
                                            <TableCell>Day</TableCell>
                                            <TableCell>Account</TableCell>
                                            <TableCell>Status</TableCell>
                                            <TableCell>Skipped months</TableCell>
                                            <TableCell align="right">Actions</TableCell>
                                        </TableRow>
                                    </TableHead>
                                    <TableBody>
                                        {payments.map((p) => (
                                            <TableRow key={p.id}>
                                                <TableCell>{p.name}</TableCell>
                                                <TableCell>{p.amount.toFixed(2)}</TableCell>
                                                <TableCell>{p.dayOfMonth}</TableCell>
                                                <TableCell>
                                                    {accounts?.find((a) => a.id === p.payAccountId)
                                                        ?.name ?? "-"}
                                                </TableCell>
                                                <TableCell>
                                                    <Chip
                                                        size="small"
                                                        variant="outlined"
                                                        label={p.active ? "Active" : "Paused"}
                                                        color={p.active ? "success" : "warning"}
                                                    />
                                                </TableCell>
                                                <TableCell>
                                                    {p.skippedMonths.length === 0 && "-"}
                                                    {p.skippedMonths.map((month) => (
                                                        <Button
                                                            key={month}
                                                            size="small"
                                                            disabled={working}
                                                            aria-label={`Undo skip of ${p.name} ${month}`}
                                                            onClick={() =>
                                                                act(
                                                                    () =>
                                                                        setSkipped({
                                                                            id: p.id,
                                                                            month,
                                                                            today: null,
                                                                        }),
                                                                    `${p.name} is no longer skipped for ${month}.`,
                                                                )
                                                            }
                                                        >
                                                            {month} · Undo
                                                        </Button>
                                                    ))}
                                                </TableCell>
                                                <TableCell
                                                    align="right"
                                                    sx={{ whiteSpace: "nowrap" }}
                                                >
                                                    <Stack
                                                        direction="row"
                                                        spacing={1}
                                                        justifyContent="flex-end"
                                                    >
                                                        <Button
                                                            size="small"
                                                            disabled={working}
                                                            aria-label={`Edit ${p.name}`}
                                                            onClick={() => setEditing(p)}
                                                        >
                                                            Edit
                                                        </Button>
                                                        <Button
                                                            size="small"
                                                            disabled={working}
                                                            aria-label={`${p.active ? "Pause" : "Resume"} ${p.name}`}
                                                            onClick={() => togglePause(p)}
                                                        >
                                                            {p.active ? "Pause" : "Resume"}
                                                        </Button>
                                                        <Button
                                                            size="small"
                                                            color="error"
                                                            disabled={working}
                                                            aria-label={`Delete ${p.name}`}
                                                            onClick={() => setDeleting(p)}
                                                        >
                                                            Delete
                                                        </Button>
                                                    </Stack>
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </Box>
                        )}
                    </Stack>
                </CardContent>
            </Card>

            {editing && (
                <RecurringPaymentDialog
                    payment={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                />
            )}
            {deleting && (
                <Dialog
                    open
                    onClose={() => setDeleting(null)}
                    aria-labelledby="delete-recurring-title"
                >
                    <DialogTitle id="delete-recurring-title">Delete {deleting.name}?</DialogTitle>
                    <DialogContent>
                        <DialogContentText>
                            It won't come due again. Drafts and transactions it already created
                            stay. To stop it for a while, pause it instead.
                        </DialogContentText>
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={() => setDeleting(null)}>Keep it</Button>
                        <Button
                            color="error"
                            variant="contained"
                            onClick={() => {
                                setDeleting(null);
                                act(() => remove(deleting.id), `${deleting.name} deleted.`);
                            }}
                        >
                            Delete payment
                        </Button>
                    </DialogActions>
                </Dialog>
            )}
        </>
    );
};
