import { FC, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Grid,
    InputAdornment,
    Stack,
    TextField,
    Typography,
} from "@mui/material";
import { AccountJson } from "../../../model/PersofiModels";
import { useAccounts } from "../../../hooks/useAccounts";
import { useAddTransaction } from "../../../hooks/useTransactions";
import { todayLocal } from "./quickExpense";
import { byName } from "./lists";
import {
    ACCOUNT_SIDES,
    AccountSide,
    AmountEntryErrors,
    AmountEntryField,
    AmountEntryInput,
    AmountEntryType,
    buildAmountEntry,
    validateAmountEntry,
} from "./otherTypes";
import { TRANSACTION_TYPE_LABELS } from "./transactionLabels";

/**
 * Income, Transfer and Credit payment in the workspace (R1-16): a date, the accounts the
 * money moves between and one amount. Each account picker offers only the account types the
 * posting matrix allows on that side. Save Draft is the basic save; R1-17 adds Save & Process.
 */
export const AmountEntryForm: FC<{ type: AmountEntryType }> = ({ type }) => {
    const navigate = useNavigate();
    const sides = ACCOUNT_SIDES[type];
    const accountsQuery = useAccounts();
    const active = useMemo(
        () => byName<AccountJson>(accountsQuery.data ?? []),
        [accountsQuery.data],
    );
    const optionsFor = (side: AccountSide) =>
        active.filter((account) => side.accountTypes.includes(account.accountType));
    const fromOptions = sides.from ? optionsFor(sides.from) : [];
    const toOptions = optionsFor(sides.to);

    const { mutateAsync: addTransaction, isPending: saving } = useAddTransaction();
    // Set synchronously on submit, so two quick submits can't both start a request.
    const submitting = useRef(false);

    const [input, setInput] = useState<AmountEntryInput>(() => ({
        date: todayLocal(),
        fromAccountId: null,
        toAccountId: null,
        amount: "",
        notes: "",
    }));
    const [showErrors, setShowErrors] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    // Only an account its picker shows counts (the R1-14 rule): validation and the request
    // match what the form displays.
    const fromAccount = fromOptions.find((a) => a.id === input.fromAccountId) ?? null;
    const toAccount = toOptions.find((a) => a.id === input.toAccountId) ?? null;
    const shownInput: AmountEntryInput = {
        ...input,
        fromAccountId: fromAccount?.id ?? null,
        toAccountId: toAccount?.id ?? null,
    };
    const errors: AmountEntryErrors = validateAmountEntry(type, shownInput);
    const shown = (field: AmountEntryField) => (showErrors ? errors[field] : undefined);

    const refs = {
        date: useRef<HTMLInputElement>(null),
        fromAccountId: useRef<HTMLInputElement>(null),
        toAccountId: useRef<HTMLInputElement>(null),
        amount: useRef<HTMLInputElement>(null),
    };
    const fieldOrder: AmountEntryField[] = ["date", "fromAccountId", "toAccountId", "amount"];

    // On open, focus the first required field that still needs a value.
    useEffect(() => {
        const first = fieldOrder.find((field) => errors[field]);
        if (first) refs[first].current?.focus();
        // Only on mount: later focus moves are the user's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const set = <K extends keyof AmountEntryInput>(key: K, value: AmountEntryInput[K]) => {
        setInput((previous) => ({ ...previous, [key]: value }));
        setSaveError(null);
    };

    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (submitting.current) return; // The button says "Saving…" while a save is in flight.
        const firstInvalid = fieldOrder.find((field) => errors[field]);
        if (firstInvalid) {
            setShowErrors(true);
            setTimeout(() => refs[firstInvalid].current?.focus());
            return;
        }
        submitting.current = true;
        try {
            const saved = await addTransaction(buildAmountEntry(type, shownInput));
            navigate(`/transactions/${saved.id}`);
        } catch (error) {
            submitting.current = false;
            // Keep everything the user typed; say what went wrong.
            setSaveError(
                error instanceof Error ? error.message : "The transaction could not be saved.",
            );
        }
    };

    const accountPicker = (
        side: AccountSide,
        field: "fromAccountId" | "toAccountId",
        options: AccountJson[],
        value: AccountJson | null,
    ) => (
        <Autocomplete
            options={options}
            value={value}
            onChange={(_e, account) => set(field, account?.id ?? null)}
            getOptionLabel={(account) => account.name}
            // A transfer can't go back into the account it comes from.
            getOptionDisabled={(account) =>
                field === "toAccountId" && sides.from !== null && account.id === input.fromAccountId
            }
            renderOption={({ key, ...props }, account) => (
                <li key={key} {...props}>
                    <Box sx={{ flexGrow: 1 }}>{account.name}</Box>
                    {side.accountTypes.length > 1 && (
                        <Typography variant="body2" color="text.secondary" component="span">
                            {account.accountType}
                        </Typography>
                    )}
                </li>
            )}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            autoHighlight
            renderInput={(params) => (
                <TextField
                    {...params}
                    label={side.label}
                    required
                    inputRef={refs[field]}
                    error={Boolean(shown(field))}
                    helperText={shown(field) ?? side.accountTypes.join(", ")}
                />
            )}
        />
    );

    const accountsFailed = accountsQuery.isError;
    const noAccountsFor = [sides.from, sides.to].filter(
        (side, index): side is AccountSide =>
            side !== null &&
            accountsQuery.isSuccess &&
            (index === 0 ? fromOptions : toOptions).length === 0,
    );

    return (
        <Box
            component="form"
            noValidate
            onSubmit={onSubmit}
            aria-label={TRANSACTION_TYPE_LABELS[type]}
        >
            <Grid container spacing={2}>
                {accountsFailed && (
                    <Grid size={12}>
                        <Alert
                            severity="error"
                            action={
                                <Button color="inherit" onClick={() => accountsQuery.refetch()}>
                                    Retry
                                </Button>
                            }
                        >
                            Couldn't load accounts. It can't be saved until they load.
                        </Alert>
                    </Grid>
                )}
                {noAccountsFor.map((side) => (
                    <Grid size={12} key={side.label}>
                        <Alert severity="warning">
                            No active {side.accountTypes.join(", ")} account for “{side.label}”. Add
                            one under Accounts first.
                        </Alert>
                    </Grid>
                ))}
                <Grid size={{ xs: 12, sm: sides.from ? 3 : 4 }}>
                    <TextField
                        label="Date"
                        type="date"
                        required
                        fullWidth
                        value={input.date}
                        onChange={(e) => set("date", e.target.value)}
                        inputRef={refs.date}
                        error={Boolean(shown("date"))}
                        helperText={shown("date")}
                        slotProps={{ inputLabel: { shrink: true } }}
                    />
                </Grid>
                {sides.from && (
                    <Grid size={{ xs: 12, sm: 3 }}>
                        {accountPicker(sides.from, "fromAccountId", fromOptions, fromAccount)}
                    </Grid>
                )}
                <Grid size={{ xs: 12, sm: sides.from ? 3 : 4 }}>
                    {accountPicker(sides.to, "toAccountId", toOptions, toAccount)}
                </Grid>
                <Grid size={{ xs: 12, sm: sides.from ? 3 : 4 }}>
                    <TextField
                        label="Amount"
                        required
                        fullWidth
                        value={input.amount}
                        onChange={(e) => set("amount", e.target.value)}
                        inputRef={refs.amount}
                        error={Boolean(shown("amount"))}
                        helperText={shown("amount")}
                        slotProps={{
                            htmlInput: { inputMode: "decimal", autoComplete: "off" },
                            input: {
                                startAdornment: <InputAdornment position="start">$</InputAdornment>,
                            },
                        }}
                    />
                </Grid>
                <Grid size={12}>
                    <TextField
                        label="Notes"
                        fullWidth
                        multiline
                        minRows={2}
                        value={input.notes}
                        onChange={(e) => set("notes", e.target.value)}
                    />
                </Grid>

                {saveError && (
                    <Grid size={12}>
                        <Alert severity="error">{saveError}</Alert>
                    </Grid>
                )}

                <Grid size={12}>
                    <Stack direction="row" spacing={2} alignItems="center">
                        <Button
                            type="submit"
                            variant="contained"
                            disabled={saving}
                            sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                        >
                            {saving ? "Saving…" : "Save Draft"}
                        </Button>
                        <Typography variant="body2" color="text.secondary">
                            Saved as a draft: it changes no balance until it is processed.
                        </Typography>
                    </Stack>
                </Grid>
            </Grid>
        </Box>
    );
};
