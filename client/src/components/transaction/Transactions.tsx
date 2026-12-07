import { FC, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import Breadcrumb from "../common/Breadcrumb";
import { Alert, Button, Card, CardContent, Grid } from "@mui/material";
import { Stack } from "@mui/system";
import TableCallToActionButton from "../common/TableCallToActionButton";
import Box from "@mui/material/Box";
import { useDialogController } from "../common/useDialogController";
import {
    ModalTypeEnum,
    TransactionItemJson,
    TransactionJson,
    TransactionTypeEnum,
} from "../../model/PersofiModels";
import { useTransactions, useProcessTransaction } from "../../hooks/useTransactions";
import TransactionsFilter from "./TransactionsFilter";
import { TransactionsList } from "./TransactionsList";
import { TransactionDialog } from "./TransactionDialog";
import { TransactionRefundDialog } from "./TransactionRefundDialog";
import { getFirstDayOfCurrentMonth } from "../common/Utilities";
import { TransactionFilters, filterTransactions } from "./transactionFilters";
import { useAccounts } from "../../hooks/useAccounts";
import { useProducts } from "../../hooks/useProducts";

const bCrumb = [{ to: "/", title: "Home" }, { title: "Transactions" }];

const emptyTransaction: TransactionJson = {
    id: 0,
    date: new Date(),
    type: TransactionTypeEnum.EXPENSE,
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
};

export const Transactions: FC = () => {
    const navigate = useNavigate();
    const [filters, setFilters] = useState<TransactionFilters>({
        searchTerm: "",
        type: null,
        status: "all",
        startDate: getFirstDayOfCurrentMonth(),
        endDate: null,
    });
    const transactionDialog = useDialogController<TransactionJson>(emptyTransaction);
    const refundTransactionDialog = useDialogController<TransactionJson>(emptyTransaction);

    const { data: transactionsData, isLoading: isTransactionsLoading } = useTransactions();
    const transactions = transactionsData || [];
    const { mutateAsync: processTx } = useProcessTransaction();

    const { data: accountsData } = useAccounts();
    const accounts = accountsData || [];

    const { data: productsData } = useProducts();
    const products = productsData || [];

    // Kept in the server's order: newest first, then the later one on the same day (R1-18).
    const { shown: filteredTransactions, hiddenDrafts } = useMemo(
        () => filterTransactions(transactions, filters),
        [transactions, filters],
    );

    const processTransaction = async (tx: TransactionJson) => {
        await processTx(tx);
    };

    return (
        <>
            <Breadcrumb title="Transactions" items={bCrumb} />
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
                                {/* The classic dialog stays reachable until R1-20. */}
                                <Button
                                    variant="outlined"
                                    onClick={() =>
                                        transactionDialog.openDialog(
                                            ModalTypeEnum.ADD,
                                            emptyTransaction,
                                        )
                                    }
                                >
                                    Add (classic)
                                </Button>
                                <TableCallToActionButton
                                    fullwidth={false}
                                    callToActionText="New Transaction"
                                    callToActionFunction={() => navigate("/transactions/new")}
                                />
                            </Stack>
                        </Stack>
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
                                openTransactionDialogWithType={transactionDialog.openDialog}
                                openRefundTransactionDialog={refundTransactionDialog.openDialog}
                                isLoading={isTransactionsLoading}
                                processTransaction={processTransaction}
                            />
                        </Box>
                    </CardContent>
                </Card>
            </Grid>

            <TransactionDialog
                selectedTransaction={transactionDialog.data}
                dialogType={transactionDialog.type}
                openDialog={transactionDialog.open}
                closeDialog={transactionDialog.closeDialog}
            />

            <TransactionRefundDialog
                transactionToRefund={refundTransactionDialog.data}
                openDialog={refundTransactionDialog.open}
                closeDialog={refundTransactionDialog.closeDialog}
                accounts={accounts}
                products={products}
            />
        </>
    );
};
