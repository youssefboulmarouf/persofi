import { FC, useMemo, useState } from "react";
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
import { ModalTypeEnum, TransactionJson, TransactionTypeEnum } from "../../../model/PersofiModels";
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
import { NewTransactionType, TRANSACTION_TYPE_LABELS, newTypeFrom } from "./transactionLabels";

const emptyTransaction = (type: TransactionTypeEnum): TransactionJson => ({
    id: 0,
    date: new Date(),
    type,
    notes: "",
    processed: false,
    items: [],
    payAccountId: null,
    counterpartyAccountId: null,
    storeId: null,
    personId: null,
    refundOfId: null,
    subtotal: 0,
    taxTotal: 0,
    grandTotal: 0,
    amount: 0,
});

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
 * Full-page transaction workspace: /transactions/new starts a transaction, /transactions/:id
 * opens a draft or a processed (read-only) one. The entry form itself arrives in R1-13 and
 * R1-16; until R1-20 the classic dialogs stay reachable from here and from the list.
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
    const [type, setType] = useState<NewTransactionType>(newTypeFrom(searchParams.get("type")));
    const [classicOpen, setClassicOpen] = useState(false);
    // Stable per type: the classic dialog resets its form whenever this object changes.
    const classicStart = useMemo(() => emptyTransaction(type), [type]);

    return (
        <Grid container spacing={3}>
            <Grid size={12}>
                <EntryModeSelector />
            </Grid>
            <Grid size={12}>
                <Card variant="outlined">
                    <CardContent>
                        <Stack
                            direction={{ xs: "column", sm: "row" }}
                            spacing={2}
                            justifyContent="space-between"
                            alignItems={{ xs: "flex-start", sm: "center" }}
                            mb={2}
                        >
                            <Typography variant="h5">{TRANSACTION_TYPE_LABELS[type]}</Typography>
                            <TransactionTypeSelector value={type} onChange={setType} />
                        </Stack>
                        {type === TransactionTypeEnum.EXPENSE ? (
                            <>
                                <QuickExpenseForm />
                                <Typography variant="body2" color="text.secondary" mt={3}>
                                    Need item rows? They arrive here soon; until then,{" "}
                                    <Button
                                        size="small"
                                        onClick={() => setClassicOpen(true)}
                                        sx={{ verticalAlign: "baseline", p: 0, minWidth: 0 }}
                                    >
                                        use the classic form
                                    </Button>
                                    .
                                </Typography>
                            </>
                        ) : (
                            <Alert
                                severity="info"
                                action={
                                    <Button color="inherit" onClick={() => setClassicOpen(true)}>
                                        Open classic form
                                    </Button>
                                }
                            >
                                {TRANSACTION_TYPE_LABELS[type]} entry in this workspace is on its
                                way. Until then, use the classic form.
                            </Alert>
                        )}
                    </CardContent>
                </Card>
            </Grid>
            <Grid size={12}>
                <BackLink />
            </Grid>
            <TransactionDialog
                selectedTransaction={classicStart}
                dialogType={ModalTypeEnum.ADD}
                openDialog={classicOpen}
                closeDialog={() => setClassicOpen(false)}
            />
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
                                    <Button variant="contained" onClick={() => setRefundOpen(true)}>
                                        Refund
                                    </Button>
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
