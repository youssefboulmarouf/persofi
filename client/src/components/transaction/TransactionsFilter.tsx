import React from "react";
import { MenuItem, Stack, TextField } from "@mui/material";
import TableSearch from "../common/TableSearch";
import { TransactionTypeEnum } from "../../model/PersofiModels";
import Autocomplete from "@mui/material/Autocomplete";
import { StatusFilter, TransactionFilters } from "./transactionFilters";
import { DatePicker, LocalizationProvider } from "@mui/x-date-pickers";
import { AdapterDateFns } from "@mui/x-date-pickers/AdapterDateFns";

interface TransactionsFilterProps {
    filters: TransactionFilters;
    setFilters: (filters: TransactionFilters) => void;
}

const TransactionsFilter: React.FC<TransactionsFilterProps> = ({ filters, setFilters }) => {
    return (
        <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap">
            <TableSearch
                searchTerm={filters.searchTerm}
                setSearchTerm={(term: string) => setFilters({ ...filters, searchTerm: term })}
            />

            <Autocomplete
                options={[
                    TransactionTypeEnum.EXPENSE,
                    TransactionTypeEnum.INCOME,
                    TransactionTypeEnum.TRANSFER,
                    TransactionTypeEnum.CREDIT_PAYMENT,
                    TransactionTypeEnum.REFUND,
                ]}
                getOptionLabel={(o) => o}
                value={filters.type}
                onChange={(e, nv) => setFilters({ ...filters, type: nv })}
                renderInput={(params) => <TextField {...params} label="Type" />}
                sx={{ minWidth: 180 }}
                size="small"
            />

            <LocalizationProvider dateAdapter={AdapterDateFns}>
                {/* TODO : Move date picker to seperated component*/}
                <DatePicker
                    label="Start Date"
                    value={filters.startDate}
                    onChange={(newValue: Date | null) =>
                        setFilters({ ...filters, startDate: newValue })
                    }
                    minDate={new Date("01/01/2024")}
                    maxDate={new Date("01/01/2047")}
                />

                <DatePicker
                    label="End Date"
                    value={filters.endDate}
                    onChange={(newValue: Date | null) =>
                        setFilters({ ...filters, endDate: newValue })
                    }
                    minDate={new Date("01/01/2024")}
                    maxDate={new Date("01/01/2047")}
                />
            </LocalizationProvider>

            <TextField
                select
                label="Status"
                size="small"
                value={filters.status}
                onChange={(e) => setFilters({ ...filters, status: e.target.value as StatusFilter })}
                sx={{ minWidth: 140 }}
            >
                <MenuItem value="all">All</MenuItem>
                <MenuItem value="draft">Drafts</MenuItem>
                <MenuItem value="processed">Processed</MenuItem>
            </TextField>
        </Stack>
    );
};

export default TransactionsFilter;
