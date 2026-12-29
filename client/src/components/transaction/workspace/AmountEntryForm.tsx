import { FC, FormEvent, useEffect, useRef, useState } from "react";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Grid,
    InputAdornment,
    TextField,
    Typography,
} from "@mui/material";
import { AccountJson, TransactionJson } from "../../../model/PersofiModels";
import { useWorkspaceReferences } from "./workspaceReferences";
import { SaveMode } from "../../../api/TransactionsApi";
import { SaveActions, SaveFailureAlert, useWorkspaceSave } from "./workspaceSave";
import { dateOnly, moneyText } from "./drafts";
import { todayLocal } from "./quickExpense";
import { choices, nameOf } from "./lists";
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
 * posting matrix allows on that side. It also opens a stored draft for editing, and saves with
 * Save Draft or Save & Process (R1-17).
 */
export const AmountEntryForm: FC<{ type: AmountEntryType; draft?: TransactionJson }> = ({
    type,
    draft,
}) => {
    const sides = ACCOUNT_SIDES[type];
    const { accounts: accountsQuery } = useWorkspaceReferences();
    const { save, savingMode, failure, edited } = useWorkspaceSave(draft?.id ?? null);

    const [input, setInput] = useState<AmountEntryInput>(() =>
        draft
            ? {
                  date: dateOnly(draft.date),
                  fromAccountId: draft.payAccountId,
                  toAccountId: draft.counterpartyAccountId,
                  amount: moneyText(draft.amount),
                  notes: draft.notes ?? "",
              }
            : { date: todayLocal(), fromAccountId: null, toAccountId: null, amount: "", notes: "" },
    );
    const [showErrors, setShowErrors] = useState(false);

    // What the draft was saved with, until the user changes it: it stays, also when it was
    // deactivated since (R1-31).
    const keptFromId =
        draft && input.fromAccountId === draft.payAccountId ? input.fromAccountId : null;
    const keptToId =
        draft && input.toAccountId === draft.counterpartyAccountId ? input.toAccountId : null;
    const accounts = accountsQuery.data;
    const optionsFor = (side: AccountSide, keptId: number | null) =>
        choices(accounts, keptId).filter((account) =>
            side.accountTypes.includes(account.accountType),
        );
    const fromOptions = sides.from ? optionsFor(sides.from, keptFromId) : [];
    const toOptions = optionsFor(sides.to, keptToId);

    // Only an account its picker shows counts (the R1-14 rule): validation and the request
    // match what the form displays. Until the accounts have loaded, the draft's own count.
    const fromAccount = fromOptions.find((a) => a.id === input.fromAccountId) ?? null;
    const toAccount = toOptions.find((a) => a.id === input.toAccountId) ?? null;
    const shownInput: AmountEntryInput = {
        ...input,
        fromAccountId: fromAccount?.id ?? (accounts ? null : keptFromId),
        toAccountId: toAccount?.id ?? (accounts ? null : keptToId),
    };
    const errors: AmountEntryErrors = validateAmountEntry(type, shownInput);
    // A failed save's field (R1-09), as this form names it. Cleared by the next edit.
    const SERVER_FIELDS: Record<string, AmountEntryField> = {
        date: "date",
        payAccountId: "fromAccountId",
        counterpartyAccountId: "toAccountId",
        amount: "amount",
    };
    const serverField = failure?.field ? SERVER_FIELDS[failure.field] : undefined;
    const shown = (field: AmountEntryField) =>
        (showErrors ? errors[field] : undefined) ??
        (serverField === field ? failure?.message : undefined);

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
        edited();
    };

    const onSubmit = (event: FormEvent) => {
        event.preventDefault();
        submit("draft");
    };

    const submit = async (mode: SaveMode) => {
        if (savingMode) return; // The buttons say "Saving…" while a save is in flight.
        const firstInvalid = fieldOrder.find((field) => errors[field]);
        if (firstInvalid) {
            setShowErrors(true);
            setTimeout(() => refs[firstInvalid].current?.focus());
            return;
        }
        await save(mode, buildAmountEntry(type, shownInput));
    };

    // After a failed save, go to the field the server named.
    useEffect(() => {
        if (serverField) setTimeout(() => refs[serverField].current?.focus());
        // Only when a new failure arrives.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [failure]);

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
            getOptionLabel={nameOf}
            // A transfer can't go back into the account it comes from.
            getOptionDisabled={(account) =>
                field === "toAccountId" && sides.from !== null && account.id === input.fromAccountId
            }
            renderOption={({ key, ...props }, account) => (
                <li key={key} {...props}>
                    <Box sx={{ flexGrow: 1 }}>{nameOf(account)}</Box>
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

                <Grid size={12}>
                    <SaveFailureAlert failure={failure} />
                </Grid>

                <Grid size={12}>
                    <SaveActions
                        savingMode={savingMode}
                        disabledReason={
                            accountsFailed
                                ? "Accounts couldn't load, so it can't be saved yet. Retry above."
                                : null
                        }
                        onProcess={() => submit("process")}
                    />
                </Grid>
            </Grid>
        </Box>
    );
};
