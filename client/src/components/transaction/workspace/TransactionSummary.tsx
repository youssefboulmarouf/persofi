import { FC } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
    Box,
    Grid,
    Link,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Typography,
} from "@mui/material";
import {
    AccountJson,
    PersonJson,
    ProductJson,
    StoreJson,
    TransactionItemJson,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";
import { TRANSACTION_TYPE_LABELS } from "./transactionLabels";

interface Props {
    transaction: TransactionJson;
    accounts: AccountJson[];
    stores: StoreJson[];
    persons: PersonJson[];
    products: ProductJson[];
}

const money = (value: number | null | undefined) => Number(value ?? 0).toFixed(2);

const nameOf = (list: { id: number; name: string }[], id: number | null) =>
    id === null ? null : (list.find((entry) => entry.id === id)?.name ?? `#${id}`);

function itemName(item: TransactionItemJson, products: ProductJson[]): string | null {
    if (!item.variantId) return null;
    for (const product of products) {
        const variant = product.variants?.find((v) => v.id === item.variantId);
        if (variant) return `${product.name} (${variant.unitSize} ${variant.unitType})`;
    }
    return null;
}

const Field: FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <Grid size={{ xs: 12, sm: 6, md: 4 }}>
        <Typography variant="caption" color="text.secondary" component="div">
            {label}
        </Typography>
        <Typography component="div">{children}</Typography>
    </Grid>
);

/** Read-only view of a stored transaction: its fields, totals and items. */
export const TransactionSummary: FC<Props> = ({
    transaction,
    accounts,
    stores,
    persons,
    products,
}) => {
    const t = transaction;
    const hasTax = t.type === TransactionTypeEnum.EXPENSE || t.type === TransactionTypeEnum.REFUND;
    const pay = nameOf(accounts, t.payAccountId);
    const counterparty = nameOf(accounts, t.counterpartyAccountId);
    const store = nameOf(stores, t.storeId);
    const person = nameOf(persons, t.personId);

    return (
        <Box>
            <Grid container spacing={2}>
                <Field label="Date">{String(t.date).slice(0, 10)}</Field>
                <Field label="Type">{TRANSACTION_TYPE_LABELS[t.type] ?? t.type}</Field>
                {pay && <Field label="Pay account">{pay}</Field>}
                {counterparty && (
                    <Field
                        label={t.type === TransactionTypeEnum.TRANSFER ? "To account" : "Account"}
                    >
                        {counterparty}
                    </Field>
                )}
                {store && <Field label="Store">{store}</Field>}
                {person && <Field label="Person">{person}</Field>}
                {t.refundOfId !== null && (
                    <Field label="Refund of">
                        <Link component={RouterLink} to={`/transactions/${t.refundOfId}`}>
                            Transaction #{t.refundOfId}
                        </Link>
                    </Field>
                )}
                {hasTax ? (
                    <>
                        <Field label="Subtotal">{money(t.subtotal)}</Field>
                        <Field label="Tax">{money(t.taxTotal)}</Field>
                        <Field label="Total">
                            <strong>{money(t.grandTotal)}</strong>
                        </Field>
                    </>
                ) : (
                    <Field label="Amount">
                        <strong>{money(t.amount)}</strong>
                    </Field>
                )}
                {t.notes && (
                    <Grid size={12}>
                        <Typography variant="caption" color="text.secondary" component="div">
                            Notes
                        </Typography>
                        <Typography sx={{ whiteSpace: "pre-wrap" }}>{t.notes}</Typography>
                    </Grid>
                )}
            </Grid>

            {t.items.length > 0 && (
                <Box mt={3} sx={{ overflowX: "auto" }}>
                    <Typography variant="subtitle1" gutterBottom>
                        Items ({t.items.length})
                    </Typography>
                    <Table size="small" aria-label="Items">
                        <TableHead>
                            <TableRow>
                                <TableCell>Description</TableCell>
                                <TableCell>Product</TableCell>
                                <TableCell align="right">Qty</TableCell>
                                <TableCell align="right">Unit price</TableCell>
                                <TableCell align="right">Line total</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {t.items.map((item, index) => (
                                <TableRow key={item.id ?? index}>
                                    <TableCell>{item.description || "—"}</TableCell>
                                    <TableCell>{itemName(item, products) ?? "—"}</TableCell>
                                    <TableCell align="right">{item.quantity}</TableCell>
                                    <TableCell align="right">{money(item.unitPrice)}</TableCell>
                                    <TableCell align="right">{money(item.lineTotal)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Box>
            )}
        </Box>
    );
};
