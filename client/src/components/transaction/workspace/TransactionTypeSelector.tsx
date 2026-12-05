import { FC } from "react";
import { MenuItem, TextField } from "@mui/material";
import {
    NEW_TRANSACTION_TYPES,
    NewTransactionType,
    TRANSACTION_TYPE_LABELS,
} from "./transactionLabels";

interface Props {
    value: NewTransactionType;
    onChange: (type: NewTransactionType) => void;
}

/** One compact select with every type a new transaction can start as; Expense by default. */
export const TransactionTypeSelector: FC<Props> = ({ value, onChange }) => (
    <TextField
        select
        size="small"
        label="Type"
        value={value}
        onChange={(event) => onChange(event.target.value as NewTransactionType)}
        sx={{ minWidth: 200 }}
    >
        {NEW_TRANSACTION_TYPES.map((type) => (
            <MenuItem key={type} value={type}>
                {TRANSACTION_TYPE_LABELS[type]}
            </MenuItem>
        ))}
    </TextField>
);
