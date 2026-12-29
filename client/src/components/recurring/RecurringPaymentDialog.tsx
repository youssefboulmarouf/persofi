import { FC, FormEvent, useRef, useState } from "react";
import {
    Alert,
    Autocomplete,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Grid,
    TextField,
} from "@mui/material";
import { RecurringPaymentJson } from "../../model/PersofiModels";
import { RecurringPaymentInput } from "../../api/RecurringPaymentsApi";
import { ApiError } from "../../api/TransactionsApi";
import { useAccounts } from "../../hooks/useAccounts";
import { useCategories } from "../../hooks/useCategories";
import { usePersons } from "../../hooks/usePersons";
import { useStores } from "../../hooks/useStores";
import { useSaveRecurringPayment } from "../../hooks/useRecurringPayments";
import { CategoryPicker } from "../common/CategoryPicker";
import { byName, joinNames } from "../transaction/workspace/lists";
import { parseMoney, todayLocal } from "../transaction/workspace/quickExpense";

interface RecurringPaymentDialogProps {
    /** The payment to edit; null adds a new one. */
    payment: RecurringPaymentJson | null;
    onClose: () => void;
}

type Field = keyof RecurringPaymentInput;
type Choice = { id: number; name: string; active: boolean };

/** Active entries, plus the one already chosen even if it was deactivated since. */
const choices = <T extends Choice>(list: T[] | undefined, chosen: number | null): T[] => {
    const all = list ?? [];
    const current = all.find((entry) => entry.id === chosen && !entry.active);
    return current ? [current, ...byName(all)] : byName(all);
};

/** Mounted only while open, so it always starts from `payment`. */
export const RecurringPaymentDialog: FC<RecurringPaymentDialogProps> = ({ payment, onClose }) => {
    const { mutateAsync: save } = useSaveRecurringPayment();
    const accounts = useAccounts();
    const stores = useStores();
    const persons = usePersons();
    const categories = useCategories();

    const [name, setName] = useState(payment?.name ?? "");
    const [amount, setAmount] = useState(payment ? payment.amount.toFixed(2) : "");
    const [day, setDay] = useState(payment ? String(payment.dayOfMonth) : "");
    const [startMonth, setStartMonth] = useState(payment?.startMonth ?? todayLocal().slice(0, 7));
    const [payAccountId, setPayAccountId] = useState(payment?.payAccountId ?? null);
    const [storeId, setStoreId] = useState(payment?.storeId ?? null);
    const [personId, setPersonId] = useState(payment?.personId ?? null);
    const [categoryId, setCategoryId] = useState(payment?.categoryId ?? null);
    const [notes, setNotes] = useState(payment?.notes ?? "");
    const [submitted, setSubmitted] = useState(false);
    const [saving, setSaving] = useState(false);
    const busy = useRef(false);
    const [failure, setFailure] = useState<{ message: string; field: string | null } | null>(null);

    const money = parseMoney(amount);
    const errors: Partial<Record<Field, string>> = {};
    if (name.trim() === "") errors.name = "Enter a name";
    if (money === null) errors.amount = "Enter the usual amount";
    else if ("error" in money) errors.amount = money.error;
    else if (money.cents <= 0) errors.amount = "Must be more than 0";
    if (payAccountId === null) errors.payAccountId = "Choose the account it is paid from";
    if (!/^\d{1,2}$/.test(day.trim()) || Number(day) < 1 || Number(day) > 31) {
        errors.dayOfMonth = "Enter a day from 1 to 31";
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) {
        errors.startMonth = "Enter a month like 2026-12";
    }
    const shown = (field: Field) =>
        (submitted ? errors[field] : undefined) ??
        (failure?.field === field ? failure.message : undefined);

    const failedLists = [
        { label: "accounts", query: accounts },
        { label: "stores", query: stores },
        { label: "persons", query: persons },
        { label: "categories", query: categories },
    ].filter(({ query }) => query.isError);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setSubmitted(true);
        // Each problem is shown on its field.
        if (Object.keys(errors).length > 0 || money === null || "error" in money) return;
        if (payAccountId === null || busy.current) return; // "Saving…" is shown meanwhile.
        busy.current = true;
        setSaving(true);
        setFailure(null);
        try {
            await save({
                id: payment?.id ?? null,
                input: {
                    name: name.trim(),
                    amount: money.cents / 100,
                    dayOfMonth: Number(day),
                    startMonth,
                    payAccountId,
                    storeId,
                    personId,
                    categoryId,
                    notes: notes.trim() || null,
                },
            });
            onClose();
        } catch (error) {
            setFailure({
                message:
                    error instanceof ApiError && error.status === 0
                        ? `${error.message} It may have been saved: check the list before saving again.`
                        : error instanceof Error
                          ? error.message
                          : String(error),
                field: error instanceof ApiError ? error.field : null,
            });
        } finally {
            busy.current = false;
            setSaving(false);
        }
    };

    const picker = (
        field: Field,
        label: string,
        list: Choice[] | undefined,
        value: number | null,
        set: (id: number | null) => void,
        required = false,
    ) => {
        const options = choices(list, value);
        return (
            <Autocomplete
                options={options}
                value={options.find((entry) => entry.id === value) ?? null}
                onChange={(_e, entry) => set(entry?.id ?? null)}
                getOptionLabel={(entry) => (entry.active ? entry.name : `${entry.name} (inactive)`)}
                getOptionKey={(entry) => entry.id}
                isOptionEqualToValue={(a, b) => a.id === b.id}
                autoHighlight
                renderInput={(params) => (
                    <TextField
                        {...params}
                        label={label}
                        required={required}
                        error={Boolean(shown(field))}
                        helperText={shown(field)}
                    />
                )}
            />
        );
    };

    return (
        <Dialog
            open
            onClose={saving ? undefined : onClose}
            aria-labelledby="recurring-payment-title"
            maxWidth="sm"
            fullWidth
        >
            <form noValidate onSubmit={submit}>
                <DialogTitle id="recurring-payment-title">
                    {payment ? `Edit ${payment.name}` : "Add recurring payment"}
                </DialogTitle>
                {/* The theme removes the top padding, which would cut off the first labels. */}
                <DialogContent sx={{ pt: "8px !important" }}>
                    <Grid container spacing={2}>
                        {failedLists.length > 0 && (
                            <Grid size={12}>
                                <Alert
                                    severity="error"
                                    action={
                                        <Button
                                            color="inherit"
                                            onClick={() =>
                                                failedLists.forEach(({ query }) => query.refetch())
                                            }
                                        >
                                            Retry
                                        </Button>
                                    }
                                >
                                    Couldn't load {joinNames(failedLists.map((l) => l.label))}.
                                </Alert>
                            </Grid>
                        )}
                        <Grid size={{ xs: 12, sm: 8 }}>
                            <TextField
                                label="Name"
                                required
                                fullWidth
                                autoFocus
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                error={Boolean(shown("name"))}
                                helperText={shown("name")}
                                slotProps={{ htmlInput: { maxLength: 80 } }}
                            />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 4 }}>
                            <TextField
                                label="Usual amount"
                                required
                                fullWidth
                                value={amount}
                                onChange={(e) => setAmount(e.target.value)}
                                error={Boolean(shown("amount"))}
                                helperText={shown("amount")}
                                slotProps={{
                                    htmlInput: { inputMode: "decimal", autoComplete: "off" },
                                }}
                            />
                        </Grid>
                        <Grid size={12}>
                            {picker(
                                "payAccountId",
                                "Pay account",
                                accounts.data,
                                payAccountId,
                                setPayAccountId,
                                true,
                            )}
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                            <TextField
                                label="Day of the month"
                                required
                                fullWidth
                                value={day}
                                onChange={(e) => setDay(e.target.value)}
                                error={Boolean(shown("dayOfMonth"))}
                                helperText={
                                    shown("dayOfMonth") ??
                                    "29 to 31 fall on the last day of a shorter month"
                                }
                                slotProps={{
                                    htmlInput: { inputMode: "numeric", autoComplete: "off" },
                                }}
                            />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                            <TextField
                                label="First month"
                                type="month"
                                required
                                fullWidth
                                value={startMonth}
                                onChange={(e) => setStartMonth(e.target.value)}
                                error={Boolean(shown("startMonth"))}
                                helperText={
                                    shown("startMonth") ??
                                    "Choose next month if this month's payment is already entered"
                                }
                                slotProps={{
                                    inputLabel: { shrink: true },
                                    htmlInput: { placeholder: "YYYY-MM" },
                                }}
                            />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                            {picker("storeId", "Store", stores.data, storeId, setStoreId)}
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                            {picker("personId", "Person", persons.data, personId, setPersonId)}
                        </Grid>
                        <Grid size={12}>
                            <CategoryPicker
                                categories={categories.data ?? []}
                                value={categoryId}
                                onChange={setCategoryId}
                                renderInput={(params) => (
                                    <TextField
                                        {...params}
                                        label="Category"
                                        error={Boolean(shown("categoryId"))}
                                        helperText={shown("categoryId")}
                                    />
                                )}
                            />
                        </Grid>
                        <Grid size={12}>
                            <TextField
                                label="Notes"
                                fullWidth
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                                error={Boolean(shown("notes"))}
                                helperText={shown("notes")}
                                slotProps={{ htmlInput: { maxLength: 100 } }}
                            />
                        </Grid>
                        {payment && (
                            <Grid size={12}>
                                <Alert severity="info">
                                    Changes apply to months you haven't added yet. Existing drafts
                                    and transactions stay as they are.
                                </Alert>
                            </Grid>
                        )}
                        {failure && (
                            <Grid size={12}>
                                <Alert severity="error" aria-label="Save failed">
                                    {failure.message}
                                </Alert>
                            </Grid>
                        )}
                    </Grid>
                </DialogContent>
                <DialogActions>
                    <Button onClick={onClose} disabled={saving}>
                        Cancel
                    </Button>
                    <Button type="submit" variant="contained" disabled={saving}>
                        {saving ? "Saving…" : "Save"}
                    </Button>
                </DialogActions>
            </form>
        </Dialog>
    );
};
