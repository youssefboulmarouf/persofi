import React, { Fragment, useState } from "react";
import Typography from "@mui/material/Typography";
import {
    Chip,
    Collapse,
    IconButton,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
} from "@mui/material";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import KeyboardArrowUpIcon from "@mui/icons-material/KeyboardArrowUp";
import DeleteButton from "../common/buttons/DeleteButton";
import { usePaginationController } from "../common/usePaginationController";
import Pagination from "../common/Pagination";
import { IdCell, useShowIds } from "../common/showIds";
import LoadingComponent from "../common/LoadingComponent";
import {
    AccountJson,
    ProductJson,
    TransactionItemJson,
    TransactionJson,
    TransactionTypeEnum,
} from "../../model/PersofiModels";
import RefundExpenseButton from "../common/buttons/RefundExpenseButton";
import ProcessTransactionButton from "../common/buttons/ProcessTransactionButton";
import IconActionButton from "../common/buttons/IconActionButton";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { useNavigate } from "react-router-dom";

interface TransactionsListProps {
    transactions: TransactionJson[];
    products: ProductJson[];
    accounts: AccountJson[];
    /** Asks before deleting a draft. */
    onDelete: (tx: TransactionJson) => void;
    processTransaction: (tx: TransactionJson) => void;
    /** The draft being processed; while set, no other process can start. */
    processingId: number | null;
    /** Why no draft can be processed right now, whichever it is; null when they can. */
    processBlocked: string | null;
    isLoading: boolean;
}

export const TransactionsList: React.FC<TransactionsListProps> = ({
    transactions,
    products,
    accounts,
    onDelete,
    processTransaction,
    processingId,
    processBlocked,
    isLoading,
}) => {
    const navigate = useNavigate();
    const showIds = useShowIds();
    const paginationController = usePaginationController<TransactionJson>(transactions);
    const [openRows, setOpenRows] = useState<Record<number, boolean>>({});

    if (isLoading) return <LoadingComponent message="Loading Transactions and Items" />;
    if (transactions.length === 0) return <Typography>No Transaction Found</Typography>;

    const toggleRow = (id: number) => setOpenRows((prev) => ({ ...prev, [id]: !prev[id] }));

    const buildItemName = (item: TransactionItemJson): string => {
        if (!item.variantId) return "—";
        const variant = products
            .flatMap((pr) => pr.variants || [])
            .find((vr) => vr.id === item.variantId);
        if (!variant) return "—";
        const product = products.find((pr) => pr.id === variant.productId);
        if (!product) return "—";
        return `${product.name} (${variant.unitSize} ${variant.unitType})`;
    };

    return (
        <Table>
            <TableHead>
                <TableRow>
                    <TableCell />
                    <IdCell>
                        <Typography variant="h6" fontSize="14px">
                            Id
                        </Typography>
                    </IdCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Date
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Type
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Notes
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Source Account
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Destination Account
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Status
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Total
                        </Typography>
                    </TableCell>
                    <TableCell align="right">
                        <Typography variant="h6" fontSize="14px">
                            Actions
                        </Typography>
                    </TableCell>
                </TableRow>
            </TableHead>

            <TableBody>
                {paginationController.data.map((tx) => (
                    <Fragment key={tx.id}>
                        {/* Clicking a row opens it: a draft resumes in the workspace, a processed
                            transaction opens read-only (R1-18). The cells with their own buttons
                            keep their clicks to themselves. */}
                        <TableRow
                            hover
                            onClick={() => navigate(`/transactions/${tx.id}`)}
                            sx={{ cursor: "pointer" }}
                        >
                            <TableCell onClick={(e) => e.stopPropagation()}>
                                <IconButton
                                    size="small"
                                    aria-label={`${openRows[tx.id] ? "Hide" : "Show"} items of transaction ${tx.id}`}
                                    onClick={() => toggleRow(tx.id)}
                                >
                                    {openRows[tx.id] ? (
                                        <KeyboardArrowUpIcon />
                                    ) : (
                                        <KeyboardArrowDownIcon />
                                    )}
                                </IconButton>
                            </TableCell>
                            <IdCell>{tx.id}</IdCell>
                            <TableCell>{String(tx.date).slice(0, 10)}</TableCell>
                            <TableCell>
                                {showIds && tx.type === TransactionTypeEnum.REFUND
                                    ? `${tx.type} [${tx.refundOfId}]`
                                    : tx.type}
                            </TableCell>
                            <TableCell>{tx.notes}</TableCell>
                            <TableCell>
                                {tx.payAccountId != null
                                    ? accounts.find((a) => a.id === tx.payAccountId)?.name
                                    : "-"}
                            </TableCell>
                            <TableCell>
                                {tx.counterpartyAccountId != null
                                    ? accounts.find((a) => a.id === tx.counterpartyAccountId)?.name
                                    : "-"}
                            </TableCell>
                            <TableCell>
                                <Chip
                                    size="small"
                                    variant="outlined"
                                    label={
                                        tx.processed
                                            ? "Processed"
                                            : tx.id === processingId
                                              ? "Processing…"
                                              : "Draft"
                                    }
                                    color={
                                        tx.processed
                                            ? "success"
                                            : tx.id === processingId
                                              ? "info"
                                              : "warning"
                                    }
                                />
                            </TableCell>

                            <TableCell>{tx.grandTotal === 0 ? tx.amount : tx.grandTotal}</TableCell>

                            <TableCell align="right" onClick={(e) => e.stopPropagation()}>
                                <IconActionButton
                                    tooltip="Open in workspace"
                                    aria-label={`Open transaction ${tx.id}`}
                                    onClick={() => navigate(`/transactions/${tx.id}`)}
                                    icon={<OpenInNewIcon />}
                                    iconSize={22}
                                />
                                {tx.type === TransactionTypeEnum.EXPENSE ? (
                                    <RefundExpenseButton
                                        tooltipText={"Refund Transaction"}
                                        disable={!tx.processed}
                                        openDialogWithType={() =>
                                            navigate(
                                                `/transactions/new?type=${TransactionTypeEnum.REFUND}&refundOf=${tx.id}`,
                                            )
                                        }
                                    />
                                ) : (
                                    ""
                                )}

                                {!tx.processed ? (
                                    <ProcessTransactionButton
                                        tooltipText={
                                            processBlocked !== null
                                                ? processBlocked
                                                : processingId === null
                                                  ? "Process transaction"
                                                  : processingId === tx.id
                                                    ? "Processing this transaction…"
                                                    : `Wait: transaction #${processingId} is processing`
                                        }
                                        disable={processingId !== null || processBlocked !== null}
                                        openDialogWithType={() => processTransaction(tx)}
                                    />
                                ) : (
                                    ""
                                )}

                                {/* Only drafts can be deleted; a processed one is permanent. */}
                                {!tx.processed && (
                                    <DeleteButton
                                        tooltipText={
                                            processingId === tx.id
                                                ? "Processing this transaction…"
                                                : "Delete draft"
                                        }
                                        disable={processingId === tx.id}
                                        openDialogWithType={() => onDelete(tx)}
                                    />
                                )}
                            </TableCell>
                        </TableRow>

                        <TableRow>
                            <TableCell colSpan={10} sx={{ p: 0, border: 0 }}>
                                <Collapse in={openRows[tx.id]} timeout="auto" unmountOnExit>
                                    <Table
                                        size="small"
                                        sx={{ backgroundColor: "rgba(0,0,0,0.02)" }}
                                    >
                                        <TableHead>
                                            <TableRow>
                                                <TableCell>
                                                    <Typography variant="subtitle2">
                                                        Variation
                                                    </Typography>
                                                </TableCell>
                                                <TableCell>
                                                    <Typography variant="subtitle2">
                                                        Description
                                                    </Typography>
                                                </TableCell>
                                                <TableCell>
                                                    <Typography variant="subtitle2">Qty</Typography>
                                                </TableCell>
                                                <TableCell>
                                                    <Typography variant="subtitle2">
                                                        Unit Price
                                                    </Typography>
                                                </TableCell>
                                                <TableCell>
                                                    <Typography variant="subtitle2">
                                                        Line Total
                                                    </Typography>
                                                </TableCell>
                                            </TableRow>
                                        </TableHead>

                                        <TableBody>
                                            {(tx.items ?? []).map((item) => (
                                                <TableRow key={item.id}>
                                                    <TableCell>{buildItemName(item)}</TableCell>
                                                    <TableCell>{item.description}</TableCell>
                                                    <TableCell>{item.quantity}</TableCell>
                                                    <TableCell>{item.unitPrice}</TableCell>
                                                    <TableCell>{item.lineTotal}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </Collapse>
                            </TableCell>
                        </TableRow>
                    </Fragment>
                ))}
            </TableBody>

            <Pagination paginationController={paginationController} />
        </Table>
    );
};
