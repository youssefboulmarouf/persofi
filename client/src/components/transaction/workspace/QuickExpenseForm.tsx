import { FC, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Collapse,
    Grid,
    InputAdornment,
    TextField,
    Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import { TransactionJson } from "../../../model/PersofiModels";
import { useWorkspaceReferences } from "./workspaceReferences";
import { ItemInputs, ItemRows, VariantOption, inputId } from "./ItemRowsEditor";
import { ItemErrors, ItemRow, allocationOf, buildItems, rowErrors } from "./itemRows";
import { useTransactions } from "../../../hooks/useTransactions";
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
import { choices, joinNames, nameOf } from "./lists";
import { SaveActions, SaveFailureAlert, useWorkspaceSave } from "./workspaceSave";
import { dateOnly, itemFieldOf, moneyText, rowsFromItems } from "./drafts";
import { isBlank } from "./itemRows";
import { SaveMode } from "../../../api/TransactionsApi";

/**
 * Quick expense entry (R1-13): date, pay account and total are all it needs. Store, person,
 * tax and notes sit under "More details". The last pay account and person are remembered,
 * and recently used accounts and stores are listed first (R1-14). Optional item rows split the
 * subtotal inline (R1-15). It also opens a stored draft for editing, and saves with Save Draft
 * or Save & Process, showing a server error next to the field it names (R1-17).
 */
export const QuickExpenseForm: FC<{ draft?: TransactionJson }> = ({ draft }) => {
    const {
        accounts: accountsQuery,
        stores: storesQuery,
        persons: personsQuery,
        categories: categoriesQuery,
        products: productsQuery,
        brands: brandsQuery,
    } = useWorkspaceReferences();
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
    // Items get the active ones, and keep those the draft was saved with (R1-28, R1-31).
    const [saved] = useState(() => {
        const ids = (key: "categoryId" | "variantId" | "brandId") =>
            new Set(
                (draft?.items ?? [])
                    .map((item) => item[key])
                    .filter((id): id is number => id !== null),
            );
        return {
            categories: ids("categoryId"),
            variants: ids("variantId"),
            brands: ids("brandId"),
        };
    });
    const categories = useMemo(
        () => (categoriesQuery.data ?? []).filter((c) => c.active || saved.categories.has(c.id)),
        [categoriesQuery.data, saved],
    );
    const brands = useMemo(
        () =>
            (brandsQuery.data ?? [])
                .filter((b) => b.active || saved.brands.has(b.id))
                .sort((a, b) => a.name.localeCompare(b.name)),
        [brandsQuery.data, saved],
    );
    const variants = useMemo<VariantOption[]>(
        () =>
            [...(productsQuery.data ?? [])]
                .sort((a, b) => a.name.localeCompare(b.name))
                .flatMap((product) =>
                    product.variants.map((variant) => ({
                        id: variant.id,
                        active: product.active && variant.active,
                        categoryId: product.categoryId,
                        label: [
                            product.name,
                            variant.description ? ` — ${variant.description}` : "",
                            ` (${variant.unitSize} ${variant.unitType})`,
                        ].join(""),
                    })),
                )
                .filter((variant) => variant.active || saved.variants.has(variant.id)),
        [productsQuery.data, saved],
    );

    const { save, savingMode, failure, edited } = useWorkspaceSave(draft?.id ?? null);

    // A stored draft opens as it was saved. A new expense starts from the pay account and
    // person of the last saved one (R1-14).
    const [input, setInput] = useState<QuickExpenseInput>(() => {
        if (draft) {
            return {
                date: dateOnly(draft.date),
                payAccountId: draft.payAccountId,
                total: moneyText(draft.grandTotal),
                tax: moneyText(draft.taxTotal, true),
                storeId: draft.storeId,
                personId: draft.personId,
                notes: draft.notes ?? "",
            };
        }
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
    // What the draft was saved with counts until the user changes it, also when it was
    // deactivated since (R1-31): losing it silently would be worse than keeping it.
    const kept = (key: "payAccountId" | "storeId" | "personId") =>
        draft && input[key] === draft[key] ? input[key] : null;
    const keptAccountId = kept("payAccountId");
    const keptStoreId = kept("storeId");
    const keptPersonId = kept("personId");
    const persons = useMemo(
        () => choices(personsQuery.data, keptPersonId),
        [personsQuery.data, keptPersonId],
    );

    // Recently used accounts and stores go first in their pickers (R1-14). If the transaction
    // list can't load, the pickers simply stay alphabetical.
    const { data: transactions } = useTransactions();
    const rankedAccounts = useMemo(
        () =>
            rankByRecent(
                choices(accountsQuery.data, keptAccountId),
                recentIds(transactions ?? [], (t) => t.payAccountId),
            ),
        [accountsQuery.data, keptAccountId, transactions],
    );
    const rankedStores = useMemo(
        () =>
            rankByRecent(
                choices(storesQuery.data, keptStoreId),
                recentIds(transactions ?? [], (t) => t.storeId),
            ),
        [storesQuery.data, keptStoreId, transactions],
    );
    const [showErrors, setShowErrors] = useState(false);
    // A draft with details shows them, so what was saved is in view.
    const [detailsOpen, setDetailsOpen] = useState(() =>
        Boolean(draft && (draft.storeId || draft.personId || draft.taxTotal || draft.notes)),
    );
    const nextRowKey = useRef(0);
    const newRowKey = () => `row-${++nextRowKey.current}`;
    const [rows, setRowsState] = useState<ItemRow[]>(() =>
        draft ? rowsFromItems(draft, newRowKey) : [],
    );
    const setRows: typeof setRowsState = (update) => {
        setRowsState(update);
        edited();
    };
    const itemInputs: ItemInputs = useRef(new Map<string, HTMLInputElement>());

    const refs = {
        date: useRef<HTMLInputElement>(null),
        payAccountId: useRef<HTMLInputElement>(null),
        total: useRef<HTMLInputElement>(null),
        tax: useRef<HTMLInputElement>(null),
    };
    // Not validated here, but the server can name them (R1-17), and then they get focus.
    const storeRef = useRef<HTMLInputElement>(null);
    const personRef = useRef<HTMLInputElement>(null);
    const fieldOrder: QuickExpenseField[] = ["date", "payAccountId", "total", "tax"];

    // A new expense's pickers only show an id that matches a loaded, active entry. A remembered
    // id counts only once its list has loaded and confirmed it (R1-14): until then, or if it was
    // deactivated, deleted or its list failed, it is treated as unset, so validation, the
    // request and what gets remembered all match what the form shows. What a draft keeps
    // counts before its list has loaded too, and a store or person always: they are optional,
    // so nothing would say they went missing.
    const selectedAccount = rankedAccounts.options.find((a) => a.id === input.payAccountId) ?? null;
    const selectedStore = rankedStores.options.find((s) => s.id === input.storeId) ?? null;
    const selectedPerson = persons.find((p) => p.id === input.personId) ?? null;
    const shownInput: QuickExpenseInput = {
        ...input,
        payAccountId: selectedAccount?.id ?? (accountsQuery.data ? null : keptAccountId),
        storeId: selectedStore?.id ?? keptStoreId,
        personId: selectedPerson?.id ?? keptPersonId,
    };

    const errors: QuickExpenseErrors = validateQuickExpense(shownInput);
    // A failed save's field (R1-09), as this form names it. Cleared by the next edit.
    const SERVER_FIELDS: Record<string, string> = {
        date: "date",
        payAccountId: "payAccountId",
        grandTotal: "total",
        subtotal: "total",
        taxTotal: "tax",
        storeId: "storeId",
        personId: "personId",
    };
    const serverField = failure?.field ? SERVER_FIELDS[failure.field] : undefined;
    const serverError = (field: string) => (serverField === field ? failure?.message : undefined);
    const shown = (field: QuickExpenseField) =>
        (showErrors ? errors[field] : undefined) ?? serverError(field);
    const { subtotalCents } = amountsOf(shownInput);

    // Item rows by the same rule: a picked id counts only while its list still offers it. What
    // the draft was saved with always counts, also when it is inactive or its list hasn't
    // loaded: anything in use can't be deleted.
    const itemRefs = {
        categoryIds: new Set([...categories.map((c) => c.id), ...Array.from(saved.categories)]),
        brandIds: new Set([...brands.map((b) => b.id), ...Array.from(saved.brands)]),
        variantLabels: new Map([
            ...Array.from(saved.variants).map((id): [number, string] => [id, ""]),
            ...variants.map((v): [number, string] => [v.id, v.label]),
        ]),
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
    // A server error about items[i] belongs to the i-th row that was sent (blank rows aren't).
    const serverItem = itemFieldOf(failure?.field ?? null);
    const serverRow = serverItem && shownRows.filter((row) => !isBlank(row))[serverItem.index];
    if (
        serverRow &&
        failure &&
        ["description", "quantity", "unitPrice", "lineTotal"].includes(serverItem.field)
    ) {
        itemErrors.set(serverRow.key, {
            ...itemErrors.get(serverRow.key),
            [serverItem.field]: failure.message,
        });
    }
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
        edited();
    };

    const onSubmit = (event: FormEvent) => {
        event.preventDefault();
        submit("draft");
    };

    const submit = async (mode: SaveMode) => {
        if (savingMode) return; // The button says "Saving…" while a save is in flight.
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
        const done = await save(mode, {
            ...buildQuickExpense(shownInput),
            items: buildItems(shownRows, itemRefs),
        });
        if (done) {
            remember({ payAccountId: shownInput.payAccountId, personId: shownInput.personId });
        }
    };

    // After a failed save, go to the field the server named: a main field (opening the details
    // if it's in there), or the named input of the item row that was sent at that position.
    useEffect(() => {
        if (serverRow && serverItem) {
            const input = itemInputs.current.get(inputId(serverRow.key, serverItem.field as never));
            setTimeout(() => input?.focus());
            return;
        }
        if (!serverField) return;
        if (serverField === "tax" || serverField === "storeId" || serverField === "personId") {
            setDetailsOpen(true);
        }
        const ref =
            serverField === "storeId"
                ? storeRef
                : serverField === "personId"
                  ? personRef
                  : refs[serverField as QuickExpenseField];
        setTimeout(() => ref.current?.focus());
        // Only when a new failure arrives.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [failure]);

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
                        getOptionLabel={nameOf}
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
                                    getOptionLabel={nameOf}
                                    isOptionEqualToValue={(a, b) => a.id === b.id}
                                    autoHighlight
                                    renderInput={(params) => (
                                        <TextField
                                            {...params}
                                            label="Store"
                                            inputRef={storeRef}
                                            error={Boolean(serverError("storeId"))}
                                            helperText={serverError("storeId")}
                                        />
                                    )}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 6 }}>
                                <Autocomplete
                                    options={persons}
                                    value={selectedPerson}
                                    onChange={(_e, person) => set("personId", person?.id ?? null)}
                                    getOptionLabel={nameOf}
                                    isOptionEqualToValue={(a, b) => a.id === b.id}
                                    autoHighlight
                                    renderInput={(params) => (
                                        <TextField
                                            {...params}
                                            label="Person"
                                            inputRef={personRef}
                                            error={Boolean(serverError("personId"))}
                                            helperText={serverError("personId")}
                                        />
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
                        showErrors={showErrors || Boolean(serverRow)}
                        allocation={allocation}
                        categories={categories}
                        variants={variants}
                        brands={brands}
                        inputs={itemInputs}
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
