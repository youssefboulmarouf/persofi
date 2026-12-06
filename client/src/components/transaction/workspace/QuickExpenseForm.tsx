import { FC, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Collapse,
    Grid,
    InputAdornment,
    Stack,
    TextField,
    Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import {
    AccountJson,
    BrandJson,
    CategoryJson,
    PersonJson,
    StoreJson,
} from "../../../model/PersofiModels";
import { useAccounts } from "../../../hooks/useAccounts";
import { useStores } from "../../../hooks/useStores";
import { usePersons } from "../../../hooks/usePersons";
import { useCategories } from "../../../hooks/useCategories";
import { useProducts } from "../../../hooks/useProducts";
import { useBrands } from "../../../hooks/useBrands";
import { ItemInputs, ItemRows, VariantOption, inputId } from "./ItemRows";
import { ItemErrors, ItemRow, allocationOf, buildItems, rowErrors } from "./itemRows";
import { useAddTransaction, useTransactions } from "../../../hooks/useTransactions";
import { rankByRecent, readRemembered, recentIds, remember } from "./entryDefaults";
import {
    QuickExpenseErrors,
    QuickExpenseField,
    QuickExpenseInput,
    amountsOf,
    buildQuickExpense,
    formatCents,
    todayLocal,
    validateQuickExpense,
} from "./quickExpense";

/** "a", "a and b", "a, b and c". */
const joinNames = (names: string[]) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const byName = <T extends { name: string; active: boolean }>(list: T[]) =>
    list.filter((entry) => entry.active).sort((a, b) => a.name.localeCompare(b.name));

/**
 * Quick expense entry (R1-13): date, pay account and total are all it needs. Store, person,
 * tax and notes sit under "More details". The last pay account and person are remembered,
 * and recently used accounts and stores are listed first (R1-14). Optional item rows split the
 * subtotal inline (R1-15). Save Draft is the basic save; R1-17 adds Save & Process,
 * idempotency keys and per-field server errors.
 */
export const QuickExpenseForm: FC = () => {
    const navigate = useNavigate();
    const accountsQuery = useAccounts();
    const storesQuery = useStores();
    const personsQuery = usePersons();
    const { data: accountsData = [] } = accountsQuery;
    const { data: storesData = [] } = storesQuery;
    const { data: personsData = [] } = personsQuery;
    const categoriesQuery = useCategories();
    const productsQuery = useProducts();
    const brandsQuery = useBrands();
    // A list that failed to load must say so; an empty picker alone looks like "no accounts".
    const failedLists = [
        { label: "accounts", query: accountsQuery },
        { label: "stores", query: storesQuery },
        { label: "people", query: personsQuery },
        { label: "categories", query: categoriesQuery },
        { label: "products", query: productsQuery },
        { label: "brands", query: brandsQuery },
    ].filter((list) => list.query.isError);
    const accountsFailed = accountsQuery.isError;
    const accounts = useMemo(() => byName<AccountJson>(accountsData), [accountsData]);
    const stores = useMemo(() => byName<StoreJson>(storesData), [storesData]);
    const persons = useMemo(() => byName<PersonJson>(personsData), [personsData]);
    const categories = useMemo(
        () => byName<CategoryJson>(categoriesQuery.data ?? []),
        [categoriesQuery.data],
    );
    const brands = useMemo(() => byName<BrandJson>(brandsQuery.data ?? []), [brandsQuery.data]);
    const variants = useMemo<VariantOption[]>(
        () =>
            byName(productsQuery.data ?? []).flatMap((product) =>
                product.variants
                    .filter((variant) => variant.active)
                    .map((variant) => ({
                        id: variant.id,
                        categoryId: product.categoryId,
                        label: [
                            product.name,
                            variant.description ? ` — ${variant.description}` : "",
                            ` (${variant.unitSize} ${variant.unitType})`,
                        ].join(""),
                    })),
            ),
        [productsQuery.data],
    );

    // Recently used accounts and stores go first in their pickers (R1-14). If the transaction
    // list can't load, the pickers simply stay alphabetical.
    const { data: transactions } = useTransactions();
    const rankedAccounts = useMemo(
        () =>
            rankByRecent(
                accounts,
                recentIds(transactions ?? [], (t) => t.payAccountId),
            ),
        [accounts, transactions],
    );
    const rankedStores = useMemo(
        () =>
            rankByRecent(
                stores,
                recentIds(transactions ?? [], (t) => t.storeId),
            ),
        [stores, transactions],
    );
    const { mutateAsync: addTransaction, isPending: saving } = useAddTransaction();
    // Set synchronously on submit: `saving` only updates on the next render, so two quick
    // submits could otherwise both start a request.
    const submitting = useRef(false);

    // Start from the pay account and person of the last saved expense (R1-14).
    const [input, setInput] = useState<QuickExpenseInput>(() => {
        const last = readRemembered();
        return {
            date: todayLocal(),
            payAccountId: last.payAccountId,
            total: "",
            tax: "",
            storeId: null,
            personId: last.personId,
            notes: "",
        };
    });
    const [showErrors, setShowErrors] = useState(false);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [rows, setRowsState] = useState<ItemRow[]>([]);
    const setRows: typeof setRowsState = (update) => {
        setRowsState(update);
        setSaveError(null);
    };
    const nextRowKey = useRef(0);
    const newRowKey = () => `row-${++nextRowKey.current}`;
    const itemInputs: ItemInputs = useRef(new Map<string, HTMLInputElement>());

    const refs = {
        date: useRef<HTMLInputElement>(null),
        payAccountId: useRef<HTMLInputElement>(null),
        total: useRef<HTMLInputElement>(null),
        tax: useRef<HTMLInputElement>(null),
    };
    const fieldOrder: QuickExpenseField[] = ["date", "payAccountId", "total", "tax"];

    // The pickers only show an id that matches a loaded, active entry. A remembered id
    // counts only once its list has loaded and confirmed it (R1-14): until then, or if it was
    // deactivated, deleted or its list failed, it is treated as unset, so validation, the
    // request and what gets remembered all match what the form shows.
    const selectedAccount = accounts.find((a) => a.id === input.payAccountId) ?? null;
    const selectedStore = stores.find((s) => s.id === input.storeId) ?? null;
    const selectedPerson = persons.find((p) => p.id === input.personId) ?? null;
    const shownInput: QuickExpenseInput = {
        ...input,
        payAccountId: selectedAccount?.id ?? null,
        storeId: selectedStore?.id ?? null,
        personId: selectedPerson?.id ?? null,
    };

    const errors: QuickExpenseErrors = validateQuickExpense(shownInput);
    const shown = (field: QuickExpenseField) => (showErrors ? errors[field] : undefined);
    const { subtotalCents } = amountsOf(shownInput);

    // Item rows by the same rule: a picked id counts only while its list still offers it.
    const itemRefs = {
        categoryIds: new Set(categories.map((c) => c.id)),
        brandIds: new Set(brands.map((b) => b.id)),
        variantLabels: new Map(variants.map((v) => [v.id, v.label])),
    };
    const shownRows = rows.map((row) => ({
        ...row,
        categoryId:
            row.categoryId !== null && itemRefs.categoryIds.has(row.categoryId)
                ? row.categoryId
                : null,
        variantId:
            row.variantId !== null && itemRefs.variantLabels.has(row.variantId)
                ? row.variantId
                : null,
        brandId: row.brandId !== null && itemRefs.brandIds.has(row.brandId) ? row.brandId : null,
    }));
    const itemErrors = new Map<string, ItemErrors>(
        shownRows.map((row) => [row.key, rowErrors(row)]),
    );
    const allocation = allocationOf(subtotalCents, shownRows);

    // On open, focus the first required field that still needs a value. A remembered account
    // counts here even before the list confirms it, so focus starts on Total; if the account
    // turns out to be unusable, the picker stays empty and submitting points the user to it.
    useEffect(() => {
        const empty = validateQuickExpense(input);
        const first = (["date", "payAccountId", "total"] as const).find((field) => empty[field]);
        if (first) refs[first].current?.focus();
        // Only on mount: later focus moves are the user's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const set = <K extends keyof QuickExpenseInput>(key: K, value: QuickExpenseInput[K]) => {
        setInput((previous) => ({ ...previous, [key]: value }));
        setSaveError(null);
    };

    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (submitting.current) return; // The button says "Saving…" while a save is in flight.
        const firstInvalid = fieldOrder.find((field) => errors[field]);
        if (firstInvalid) {
            // Show every field error and take the user to the first one.
            setShowErrors(true);
            if (firstInvalid === "tax") setDetailsOpen(true);
            setTimeout(() => refs[firstInvalid].current?.focus());
            return;
        }
        const invalidRow = shownRows.find(
            (row) => Object.keys(itemErrors.get(row.key) ?? {}).length,
        );
        if (invalidRow) {
            // Item errors come after the main fields; show them and go to the first one.
            setShowErrors(true);
            const field = Object.keys(itemErrors.get(invalidRow.key)!)[0];
            setTimeout(() =>
                itemInputs.current.get(inputId(invalidRow.key, field as never))?.focus(),
            );
            return;
        }
        submitting.current = true;
        try {
            const saved = await addTransaction({
                ...buildQuickExpense(shownInput),
                items: buildItems(shownRows, itemRefs),
            });
            remember({ payAccountId: shownInput.payAccountId, personId: shownInput.personId });
            navigate(`/transactions/${saved.id}`);
        } catch (error) {
            submitting.current = false;
            // Keep everything the user typed; say what went wrong.
            setSaveError(
                error instanceof Error ? error.message : "The expense could not be saved.",
            );
        }
    };

    const hasDetails = Boolean(
        shownInput.storeId || shownInput.personId || input.tax || input.notes,
    );

    return (
        <Box component="form" noValidate onSubmit={onSubmit} aria-label="Quick expense">
            <Grid container spacing={2}>
                {failedLists.length > 0 && (
                    <Grid size={12}>
                        <Alert
                            severity={accountsFailed ? "error" : "warning"}
                            action={
                                <Button
                                    color="inherit"
                                    onClick={() =>
                                        failedLists.forEach((list) => list.query.refetch())
                                    }
                                >
                                    Retry
                                </Button>
                            }
                        >
                            Couldn't load {joinNames(failedLists.map((list) => list.label))}.
                            {accountsFailed
                                ? " An expense needs a pay account, so it can't be saved until they load."
                                : " The other fields still work."}
                        </Alert>
                    </Grid>
                )}
                <Grid size={{ xs: 12, sm: 4 }}>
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
                <Grid size={{ xs: 12, sm: 4 }}>
                    <Autocomplete
                        options={rankedAccounts.options}
                        groupBy={(account) =>
                            rankedAccounts.isRecent(account) ? "Recent" : "All accounts"
                        }
                        value={selectedAccount}
                        onChange={(_e, account) => set("payAccountId", account?.id ?? null)}
                        getOptionLabel={(account) => account.name}
                        isOptionEqualToValue={(a, b) => a.id === b.id}
                        autoHighlight
                        renderInput={(params) => (
                            <TextField
                                {...params}
                                label="Pay account"
                                required
                                inputRef={refs.payAccountId}
                                error={Boolean(shown("payAccountId"))}
                                helperText={shown("payAccountId")}
                            />
                        )}
                    />
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                    <TextField
                        label="Total"
                        required
                        fullWidth
                        value={input.total}
                        onChange={(e) => set("total", e.target.value)}
                        inputRef={refs.total}
                        error={Boolean(shown("total"))}
                        helperText={shown("total") ?? "The amount on the receipt"}
                        slotProps={{
                            htmlInput: { inputMode: "decimal", autoComplete: "off" },
                            input: {
                                startAdornment: <InputAdornment position="start">$</InputAdornment>,
                            },
                        }}
                    />
                </Grid>

                <Grid size={12}>
                    <Button
                        onClick={() => setDetailsOpen((open) => !open)}
                        aria-expanded={detailsOpen}
                        aria-controls="quick-expense-details"
                        endIcon={detailsOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                    >
                        More details{!detailsOpen && hasDetails ? " (filled in)" : ""}
                    </Button>
                    <Collapse in={detailsOpen} id="quick-expense-details" unmountOnExit={false}>
                        <Grid container spacing={2} mt={1}>
                            <Grid size={{ xs: 12, sm: 6 }}>
                                <Autocomplete
                                    options={rankedStores.options}
                                    groupBy={(store) =>
                                        rankedStores.isRecent(store) ? "Recent" : "All stores"
                                    }
                                    value={selectedStore}
                                    onChange={(_e, store) => set("storeId", store?.id ?? null)}
                                    getOptionLabel={(store) => store.name}
                                    isOptionEqualToValue={(a, b) => a.id === b.id}
                                    autoHighlight
                                    renderInput={(params) => (
                                        <TextField {...params} label="Store" />
                                    )}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 6 }}>
                                <Autocomplete
                                    options={persons}
                                    value={selectedPerson}
                                    onChange={(_e, person) => set("personId", person?.id ?? null)}
                                    getOptionLabel={(person) => person.name}
                                    isOptionEqualToValue={(a, b) => a.id === b.id}
                                    autoHighlight
                                    renderInput={(params) => (
                                        <TextField {...params} label="Person" />
                                    )}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 6 }}>
                                <TextField
                                    label="Tax"
                                    fullWidth
                                    value={input.tax}
                                    placeholder="0.00"
                                    onChange={(e) => set("tax", e.target.value)}
                                    inputRef={refs.tax}
                                    error={Boolean(shown("tax"))}
                                    helperText={shown("tax") ?? "Included in the total"}
                                    slotProps={{
                                        htmlInput: { inputMode: "decimal", autoComplete: "off" },
                                    }}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 6 }}>
                                <Typography
                                    variant="caption"
                                    color="text.secondary"
                                    component="div"
                                >
                                    Subtotal (total − tax)
                                </Typography>
                                <Typography aria-label="Subtotal" sx={{ py: 1 }}>
                                    {subtotalCents === null ? "—" : formatCents(subtotalCents)}
                                </Typography>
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
                        </Grid>
                    </Collapse>
                </Grid>

                <Grid size={12}>
                    <ItemRows
                        rows={rows}
                        setRows={setRows}
                        newKey={newRowKey}
                        errors={itemErrors}
                        showErrors={showErrors}
                        allocation={allocation}
                        categories={categories}
                        variants={variants}
                        brands={brands}
                        inputs={itemInputs}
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
