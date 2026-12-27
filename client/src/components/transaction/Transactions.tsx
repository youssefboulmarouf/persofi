import { FC, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import Breadcrumb from "../common/Breadcrumb";
import { Alert, Button, Card, CardContent, Grid } from "@mui/material";
import { Stack } from "@mui/system";
import TableCallToActionButton from "../common/TableCallToActionButton";
import Box from "@mui/material/Box";
import { TransactionJson } from "../../model/PersofiModels";
import { useTransactions, useProcessTransaction } from "../../hooks/useTransactions";
import TransactionsFilter from "./TransactionsFilter";
import { TransactionsList } from "./TransactionsList";
import { BatchResult, ProcessDraftsDialog } from "./ProcessDraftsDialog";
import { DraftBatch, planDraftBatch } from "./draftBatch";
import { todayLocal } from "./workspace/quickExpense";
import { DeleteDraftDialog } from "./workspace/DeleteDraftDialog";
import { DeletedState } from "./workspace/workspaceSave";
import { getFirstDayOfCurrentMonth } from "../common/Utilities";
import { TransactionFilters, filterTransactions } from "./transactionFilters";
import { DuePayments } from "../recurring/DuePayments";
import { useQueryClient } from "@tanstack/react-query";
import { transactionKeys } from "../../hooks/transactionCache";
import {
    ADDING_BLOCKS_PROCESSING,
    beginPosting,
    usePostingActivity,
    whyNotProcess,
    whyNotProcessNow,
} from "../../hooks/postingActivity";
import { UnconfirmedDrafts } from "../recurring/UnconfirmedDrafts";
import { useAccounts } from "../../hooks/useAccounts";
import { useProducts } from "../../hooks/useProducts";

const bCrumb = [{ to: "/", title: "Home" }, { title: "Transactions" }];

export const Transactions: FC = () => {
    const navigate = useNavigate();
    const [filters, setFilters] = useState<TransactionFilters>({
        searchTerm: "",
        type: null,
        status: "all",
        startDate: getFirstDayOfCurrentMonth(),
        endDate: null,
    });
    const [deleting, setDeleting] = useState<TransactionJson | null>(null);
    // A draft deleted on its own page (or here) is named above the list.
    const location = useLocation();
    const deletedId = (location.state as DeletedState | null)?.deleted ?? null;
    const [processFailure, setProcessFailure] = useState<string | null>(null);
    // Shown on its row; every process button is disabled until it finishes. The ref also stops a
    // second click landing before React re-renders the disabled buttons.
    const [processingId, setProcessingId] = useState<number | null>(null);
    const processing = useRef(false);
    // "Process all drafts" (R1-22): the confirmed plan while its dialog is open, then its result.
    const [batch, setBatch] = useState<DraftBatch | null>(null);
    const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
    const batchKeys = useRef(new Map<number, string>());

    const { data: transactionsData, isLoading: isTransactionsLoading } = useTransactions();
    const transactions = transactionsData || [];
    const { mutateAsync: processTx } = useProcessTransaction();
    const queryClient = useQueryClient();
    const activity = usePostingActivity();
    const processBlocked = whyNotProcess(activity);

    const { data: accountsData } = useAccounts();
    const accounts = accountsData || [];

    const { data: productsData } = useProducts();
    const products = productsData || [];

    // Kept in the server's order: newest first, then the later one on the same day (R1-18).
    const { shown: filteredTransactions, hiddenDrafts } = useMemo(
        () => filterTransactions(transactions, filters),
        [transactions, filters],
    );

    // Every draft, whatever the filters show: a hidden older one would be blocked by a later one.
    const readyDrafts = planDraftBatch(transactions, todayLocal()).ready.length;
    const openBatch = () => {
        setBatchResult(null);
        setProcessFailure(null);
        // From the cache: drafts added a moment ago may not have been rendered yet.
        const latest = queryClient.getQueryData<TransactionJson[]>(transactionKeys.list);
        setBatch(planDraftBatch(latest ?? transactions, todayLocal()));
    };

    const processTransaction = async (tx: TransactionJson) => {
        // One at a time: the buttons are disabled and the note above the list says which one runs.
        if (processing.current) return;
        setProcessFailure(null);
        setBatchResult(null);
        const end = beginPosting(queryClient, "processing");
        if (!end) {
            setProcessFailure(whyNotProcessNow(queryClient));
            return;
        }
        processing.current = true;
        setProcessingId(tx.id);
        try {
            await processTx({ transaction: tx });
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            setProcessFailure(`Transaction #${tx.id} was not processed: ${reason}`);
        } finally {
            end();
            processing.current = false;
            setProcessingId(null);
        }
    };

    return (
        <>
            <Breadcrumb title="Transactions" items={bCrumb} />
            <DuePayments />
            <Grid container mt={3}>
                <Card
                    sx={{ padding: 0, borderColor: (theme) => theme.palette.divider }}
                    variant="outlined"
                >
                    <CardContent>
                        <Stack
                            justifyContent="space-between"
                            direction={{ xs: "column", sm: "row" }}
                            spacing={{ xs: 1, sm: 2, md: 4 }}
                        >
                            <TransactionsFilter filters={filters} setFilters={setFilters} />
                            <Stack direction="row" spacing={1} alignItems="center">
                                {readyDrafts > 0 && (
                                    <Button
                                        variant="outlined"
                                        onClick={openBatch}
                                        disabled={processingId !== null || processBlocked !== null}
                                        sx={{ whiteSpace: "nowrap" }}
                                    >
                                        Process all drafts ({readyDrafts})
                                    </Button>
                                )}
                                <TableCallToActionButton
                                    fullwidth={false}
                                    callToActionText="New Transaction"
                                    callToActionFunction={() => navigate("/transactions/new")}
                                />
                            </Stack>
                        </Stack>
                        {deletedId !== null && (
                            <Alert severity="success" sx={{ mt: 2 }} aria-label="Deleted">
                                Draft #{deletedId} deleted.
                            </Alert>
                        )}
                        <UnconfirmedDrafts />
                        {activity === "adding" && (
                            <Alert
                                severity="info"
                                sx={{ mt: 2 }}
                                aria-label="Adding recurring payments"
                            >
                                {ADDING_BLOCKS_PROCESSING}
                            </Alert>
                        )}
                        {processingId !== null && (
                            <Alert severity="info" sx={{ mt: 2 }} aria-label="Processing">
                                Processing transaction #{processingId}… Other drafts can be
                                processed when it finishes.
                            </Alert>
                        )}
                        {processFailure && (
                            <Alert
                                severity="error"
                                sx={{ mt: 2 }}
                                aria-label="Process failed"
                                onClose={() => setProcessFailure(null)}
                            >
                                {processFailure}
                            </Alert>
                        )}
                        {batchResult && !batchResult.failure && (
                            <Alert
                                severity="success"
                                sx={{ mt: 2 }}
                                aria-label="Drafts processed"
                                onClose={() => setBatchResult(null)}
                            >
                                {batchResult.processed === 1
                                    ? "1 draft processed."
                                    : `${batchResult.processed} drafts processed.`}
                            </Alert>
                        )}
                        {batchResult?.failure && (
                            <Alert
                                severity="error"
                                sx={{ mt: 2 }}
                                aria-label="Batch stopped"
                                action={
                                    <Button
                                        color="inherit"
                                        component={RouterLink}
                                        to={`/transactions/${batchResult.failure.id}`}
                                        sx={{ whiteSpace: "nowrap" }}
                                    >
                                        Open #{batchResult.failure.id}
                                    </Button>
                                }
                            >
                                {batchResult.processed} of {batchResult.total} drafts processed.
                                Stopped at #{batchResult.failure.id}: {batchResult.failure.reason}
                                {batchResult.failure.uncertain &&
                                    ` Draft #${batchResult.failure.id} isn't counted, but it may have been processed.`}
                            </Alert>
                        )}
                        {hiddenDrafts > 0 && filters.status !== "processed" && (
                            <Alert
                                severity="info"
                                sx={{ mt: 2 }}
                                aria-label="Drafts outside the dates"
                                action={
                                    <Button
                                        color="inherit"
                                        onClick={() =>
                                            setFilters({
                                                ...filters,
                                                startDate: null,
                                                endDate: null,
                                            })
                                        }
                                    >
                                        Show all dates
                                    </Button>
                                }
                            >
                                {hiddenDrafts === 1
                                    ? "1 more draft is outside the selected dates."
                                    : `${hiddenDrafts} more drafts are outside the selected dates.`}
                            </Alert>
                        )}
                        <Box sx={{ overflowX: "auto" }} mt={3}>
                            <TransactionsList
                                transactions={filteredTransactions}
                                products={products}
                                accounts={accounts}
                                onDelete={setDeleting}
                                isLoading={isTransactionsLoading}
                                processTransaction={processTransaction}
                                processingId={processingId}
                                processBlocked={processBlocked}
                            />
                        </Box>
                    </CardContent>
                </Card>
            </Grid>

            {batch && (
                <ProcessDraftsDialog
                    batch={batch}
                    accounts={accounts}
                    keys={batchKeys.current}
                    onClose={() => setBatch(null)}
                    onFinished={(result) => {
                        setBatch(null);
                        setBatchResult(result);
                    }}
                />
            )}

            <DeleteDraftDialog
                draft={deleting}
                onClose={() => setDeleting(null)}
                onDeleted={(draft) => {
                    setDeleting(null);
                    const state: DeletedState = { deleted: draft.id };
                    navigate("/transactions", { replace: true, state });
                }}
            />
        </>
    );
};
