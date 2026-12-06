import { FC, useState } from "react";
import { Link as RouterLink, useParams, useSearchParams } from "react-router-dom";
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Chip,
    Grid,
    Stack,
    Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import Breadcrumb from "../../common/Breadcrumb";
import LoadingComponent from "../../common/LoadingComponent";
import { ModalTypeEnum, TransactionTypeEnum } from "../../../model/PersofiModels";
import { useTransaction } from "../../../hooks/useTransactions";
import { useAccounts } from "../../../hooks/useAccounts";
import { useStores } from "../../../hooks/useStores";
import { usePersons } from "../../../hooks/usePersons";
import { useProducts } from "../../../hooks/useProducts";
import { TransactionDialog } from "../TransactionDialog";
import { TransactionRefundDialog } from "../TransactionRefundDialog";
import { EntryModeSelector } from "./EntryModeSelector";
import { TransactionTypeSelector } from "./TransactionTypeSelector";
import { TransactionSummary } from "./TransactionSummary";
import { QuickExpenseForm } from "./QuickExpenseForm";
import { AmountEntryForm } from "./AmountEntryForm";
import { RefundForm } from "./RefundForm";
import { NewTransactionType, TRANSACTION_TYPE_LABELS, newTypeFrom } from "./transactionLabels";

/** A positive integer id from the route, or null when the segment can't be one. */
function parseId(raw: string | undefined): number | null {
    if (!raw || !/^\d+$/.test(raw)) return null;
    const id = Number(raw);
    // Past MAX_SAFE_INTEGER, Number() rounds to some other id, or to Infinity.
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const BackLink: FC = () => (
    <Button component={RouterLink} to="/transactions" startIcon={<ArrowBackIcon />}>
        Back to transactions
    </Button>
);

/**
 * Full-page transaction workspace: /transactions/new starts a transaction (Expense by default,
 * or ?type=...; a refund is ?type=Refund&refundOf=<expense id>), and /transactions/:id opens a
 * draft or a processed (read-only) one. Until R1-20 the classic dialogs stay reachable for
 * editing drafts, the one-click refund and from the list.
 */
export const TransactionWorkspace: FC = () => {
    const { id: rawId } = useParams();
    const isNew = rawId === undefined;
    const id = isNew ? null : parseId(rawId);
    const title = isNew ? "New Transaction" : `Transaction #${rawId}`;
    const crumbs = [
        { to: "/", title: "Home" },
        { to: "/transactions", title: "Transactions" },
        { title: isNew ? "New" : `#${rawId}` },
    ];

    return (
        <>
            <Breadcrumb title={title} items={crumbs} />
            <Box mt={3}>
                {isNew ? (
                    <NewTransaction />
                ) : id === null ? (
                    <NotFound rawId={rawId} />
                ) : (
                    <ExistingTransaction id={id} />
                )}
            </Box>
        </>
    );
};

const NewTransaction: FC = () => {
    const [searchParams] = useSearchParams();
    const refundOfId =
        searchParams.get("type") === TransactionTypeEnum.REFUND
            ? parseId(searchParams.get("refundOf") ?? undefined)
            : null;
    const [type, setType] = useState<NewTransactionType>(newTypeFrom(searchParams.get("type")));

    return (
        <Grid container spacing={3}>
            <Grid size={12}>
                <EntryModeSelector />
            </Grid>
            <Grid size={12}>
                <Card variant="outlined">
                    <CardContent>
                        {refundOfId !== null ? (
                            <>
                                <Typography variant="h5" mb={2}>
                                    {TRANSACTION_TYPE_LABELS[TransactionTypeEnum.REFUND]}
                                </Typography>
                                <RefundForm refundOfId={refundOfId} />
                            </>
                        ) : (
                            <>
                                <Stack
                                    direction={{ xs: "column", sm: "row" }}
                                    spacing={2}
                                    justifyContent="space-between"
                                    alignItems={{ xs: "flex-start", sm: "center" }}
                                    mb={2}
                                >
                                    <Typography variant="h5">
                                        {TRANSACTION_TYPE_LABELS[type]}
                                    </Typography>
                                    <TransactionTypeSelector value={type} onChange={setType} />
                                </Stack>
                                {type === TransactionTypeEnum.EXPENSE ? (
                                    <QuickExpenseForm />
                                ) : (
                                    // A fresh form per type: the account sides differ.
                                    <AmountEntryForm key={type} type={type} />
                                )}
                            </>
                        )}
                    </CardContent>
                </Card>
            </Grid>
            <Grid size={12}>
                <BackLink />
            </Grid>
        </Grid>
    );
};

const NotFound: FC<{ rawId: string | undefined }> = ({ rawId }) => (
    <Stack spacing={2} alignItems="flex-start">
        <Alert severity="warning">Transaction {rawId ? `#${rawId}` : ""} was not found.</Alert>
        <BackLink />
    </Stack>
);

const ExistingTransaction: FC<{ id: number }> = ({ id }) => {
    const { data: transaction, isLoading, error, refetch } = useTransaction(id);
    const { data: accounts = [] } = useAccounts();
    const { data: stores = [] } = useStores();
    const { data: persons = [] } = usePersons();
    const { data: products = [] } = useProducts();
    const [classicOpen, setClassicOpen] = useState(false);
    const [refundOpen, setRefundOpen] = useState(false);

    if (isLoading) return <LoadingComponent message="Loading the transaction" />;
    if (error) {
        return (
            <Stack spacing={2} alignItems="flex-start">
                <Alert
                    severity="error"
                    action={
                        <Button color="inherit" onClick={() => refetch()}>
                            Retry
                        </Button>
                    }
                >
                    {error.message}
                </Alert>
                <BackLink />
            </Stack>
        );
    }
    if (!transaction) return <NotFound rawId={String(id)} />;

    const processed = transaction.processed;
    const canRefund = processed && transaction.type === TransactionTypeEnum.EXPENSE;

    return (
        <Grid container spacing={3}>
            <Grid size={12}>
                <Card variant="outlined">
                    <CardContent>
                        <Stack
                            direction={{ xs: "column", sm: "row" }}
                            spacing={2}
                            justifyContent="space-between"
                            alignItems={{ xs: "flex-start", sm: "center" }}
                            mb={3}
                        >
                            <Stack direction="row" spacing={1} alignItems="center">
                                <Typography variant="h5">
                                    {TRANSACTION_TYPE_LABELS[transaction.type] ?? transaction.type}
                                </Typography>
                                {processed ? (
                                    <Chip label="Processed · read-only" color="success" />
                                ) : (
                                    <Chip label="Draft" color="warning" />
                                )}
                            </Stack>
                            <Stack direction="row" spacing={1}>
                                {canRefund && (
                                    <>
                                        <Button
                                            variant="contained"
                                            component={RouterLink}
                                            to={`/transactions/new?type=${TransactionTypeEnum.REFUND}&refundOf=${transaction.id}`}
                                        >
                                            Refund
                                        </Button>
                                        {/* Saves and processes at once; R1-17 brings that to the workspace. */}
                                        <Button
                                            variant="outlined"
                                            onClick={() => setRefundOpen(true)}
                                        >
                                            Refund now (classic)
                                        </Button>
                                    </>
                                )}
                                {!processed && (
                                    <Button variant="outlined" onClick={() => setClassicOpen(true)}>
                                        Edit in classic form
                                    </Button>
                                )}
                            </Stack>
                        </Stack>
                        <TransactionSummary
                            transaction={transaction}
                            accounts={accounts}
                            stores={stores}
                            persons={persons}
                            products={products}
                        />
                    </CardContent>
                </Card>
            </Grid>
            <Grid size={12}>
                <BackLink />
            </Grid>
            {!processed && (
                <TransactionDialog
                    selectedTransaction={transaction}
                    dialogType={ModalTypeEnum.UPDATE}
                    openDialog={classicOpen}
                    closeDialog={() => setClassicOpen(false)}
                />
            )}
            {canRefund && (
                <TransactionRefundDialog
                    transactionToRefund={transaction}
                    openDialog={refundOpen}
                    closeDialog={() => setRefundOpen(false)}
                    accounts={accounts}
                    products={products}
                />
            )}
        </Grid>
    );
};
