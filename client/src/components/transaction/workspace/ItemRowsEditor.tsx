import {
    Dispatch,
    FC,
    KeyboardEvent,
    MutableRefObject,
    SetStateAction,
    useEffect,
    useRef,
    useState,
} from "react";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Chip,
    Grid,
    IconButton,
    Paper,
    Stack,
    TextField,
    Tooltip,
    Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import { BrandJson, CategoryJson } from "../../../model/PersofiModels";
import { CategoryPicker } from "../../common/CategoryPicker";
import { nameOf } from "./lists";
import { formatCents } from "./quickExpense";
import {
    ItemAllocation,
    ItemErrors,
    ItemField,
    ItemRow,
    ItemizationStatus,
    editRow,
    emptyRow,
    hasLineMismatch,
} from "./itemRows";

export interface VariantOption {
    id: number;
    label: string;
    /** Whether it and its product are active. */
    active: boolean;
    /** The product's category, offered when the row has none yet. */
    categoryId: number;
}

/** Every focusable input of a row, in Tab order. */
type RowInput = ItemField | "categoryId" | "variantId" | "brandId";

/** Inputs of the item rows by `${row key}:${input}`, so the form can focus a field with an error. */
export type ItemInputs = MutableRefObject<Map<string, HTMLInputElement>>;
export const inputId = (key: string, input: RowInput) => `${key}:${input}`;

/** Enter moves through these in order; from the line total (or a picker) it goes to the next row. */
const ENTER_NEXT: Partial<Record<RowInput, RowInput>> = {
    description: "quantity",
    quantity: "unitPrice",
    unitPrice: "lineTotal",
};

const STATUS: Record<
    ItemizationStatus,
    { label: string; color: "default" | "info" | "warning" | "success" }
> = {
    [ItemizationStatus.NOT_ITEMIZED]: { label: "Not itemized", color: "default" },
    [ItemizationStatus.PARTIAL]: { label: "Partly itemized", color: "info" },
    [ItemizationStatus.NEEDS_REVIEW]: { label: "Needs review", color: "warning" },
    [ItemizationStatus.COMPLETE]: { label: "Fully itemized", color: "success" },
};

interface ItemRowsProps {
    rows: ItemRow[];
    setRows: Dispatch<SetStateAction<ItemRow[]>>;
    /** A new stable row key. */
    newKey: () => string;
    errors: Map<string, ItemErrors>;
    showErrors: boolean;
    allocation: ItemAllocation;
    /** The active ones, and any inactive one a row may keep; only that row offers it. */
    categories: CategoryJson[];
    variants: VariantOption[];
    brands: BrandJson[];
    inputs: ItemInputs;
}

/**
 * Optional inline itemization (R1-15). Rows split the subtotal for the user's records; they
 * never change the total, and whatever is left unallocated never blocks saving.
 */
export const ItemRows: FC<ItemRowsProps> = ({
    rows,
    setRows,
    newKey,
    errors,
    showErrors,
    allocation,
    categories,
    variants,
    brands,
    inputs,
}) => {
    const [pendingFocus, setPendingFocus] = useState<string | null>(null);
    const [cleared, setCleared] = useState<ItemRow[] | null>(null);
    const addButton = useRef<HTMLButtonElement>(null);

    // Focus moves to a row that was just added once React has rendered it.
    useEffect(() => {
        if (pendingFocus === null) return;
        if (pendingFocus === "add") addButton.current?.focus();
        else inputs.current.get(pendingFocus)?.focus();
        setPendingFocus(null);
    }, [pendingFocus, rows, inputs]);

    const register = (key: string, input: RowInput) => (el: HTMLInputElement | null) => {
        if (el) inputs.current.set(inputId(key, input), el);
        else inputs.current.delete(inputId(key, input));
    };
    const tag = (key: string, input: RowInput) => ({
        "data-item-row": key,
        "data-item-input": input,
    });

    const update = (key: string, change: (row: ItemRow) => ItemRow) => {
        setRows((previous) => previous.map((row) => (row.key === key ? change(row) : row)));
        setCleared(null);
    };

    /** The id, or null when it is inactive or unknown. */
    const activeId = (list: { id: number; active: boolean }[], id: number | null) =>
        list.some((entry) => entry.id === id && entry.active) ? id : null;

    const add = (afterKey?: string, copyOf?: ItemRow) => {
        const key = newKey();
        const row = copyOf
            ? // A copy is a new item, and those can't get anything inactive.
              {
                  ...copyOf,
                  key,
                  categoryId: activeId(categories, copyOf.categoryId),
                  variantId: activeId(variants, copyOf.variantId),
                  brandId: activeId(brands, copyOf.brandId),
              }
            : emptyRow(key);
        setRows((previous) => {
            const at = afterKey ? previous.findIndex((r) => r.key === afterKey) + 1 : 0;
            return afterKey
                ? [...previous.slice(0, at), row, ...previous.slice(at)]
                : [...previous, row];
        });
        setCleared(null);
        setPendingFocus(inputId(key, "description"));
    };

    const remove = (key: string) => {
        const index = rows.findIndex((row) => row.key === key);
        const next = rows[index + 1] ?? rows[index - 1];
        setRows((previous) => previous.filter((row) => row.key !== key));
        setPendingFocus(next ? inputId(next.key, "description") : "add");
    };

    const clearAll = () => {
        setCleared(rows);
        setRows([]);
        setPendingFocus("add");
    };

    const undoClear = () => {
        if (!cleared) return;
        setRows(cleared);
        setCleared(null);
        if (cleared[0]) setPendingFocus(inputId(cleared[0].key, "description"));
    };

    // Enter moves on instead of submitting the form: through description, quantity and unit
    // price, then from the line total (or a closed picker) to the next row, adding one at the
    // end. A picker with its list open uses Enter to pick an option and marks the event handled.
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Enter" || event.isDefaultPrevented()) return;
        const target = event.target as HTMLElement;
        const key = target.dataset.itemRow;
        const input = target.dataset.itemInput as RowInput | undefined;
        if (!key || !input) return;
        event.preventDefault();
        const next = ENTER_NEXT[input];
        if (next) {
            inputs.current.get(inputId(key, next))?.focus();
            return;
        }
        const index = rows.findIndex((row) => row.key === key);
        const following = rows[index + 1];
        if (following) inputs.current.get(inputId(following.key, "description"))?.focus();
        else add(key);
    };

    const shown = (key: string, field: ItemField) =>
        showErrors ? errors.get(key)?.[field] : undefined;

    return (
        <Box onKeyDown={onKeyDown}>
            <Stack spacing={1.5}>
                {rows.map((row, index) => {
                    const n = index + 1;
                    const variant = variants.find((v) => v.id === row.variantId) ?? null;
                    const brand = brands.find((b) => b.id === row.brandId) ?? null;
                    const mismatch = !errors.get(row.key)?.lineTotal && hasLineMismatch(row);
                    const money = (field: ItemField, label: string) => (
                        <TextField
                            label={label}
                            size="small"
                            fullWidth
                            value={row[field]}
                            onChange={(e) =>
                                update(row.key, (r) => editRow(r, field, e.target.value))
                            }
                            inputRef={register(row.key, field)}
                            error={Boolean(shown(row.key, field))}
                            helperText={
                                shown(row.key, field) ??
                                (field === "lineTotal" && mismatch
                                    ? "≠ qty × price: review"
                                    : undefined)
                            }
                            slotProps={{
                                htmlInput: {
                                    inputMode: "decimal",
                                    autoComplete: "off",
                                    ...tag(row.key, field),
                                },
                            }}
                        />
                    );
                    return (
                        <Paper
                            key={row.key}
                            variant="outlined"
                            sx={{ p: 1.5 }}
                            role="group"
                            aria-label={`Item ${n}`}
                        >
                            <Stack direction="row" alignItems="center" mb={1}>
                                <Typography
                                    variant="body2"
                                    color="text.secondary"
                                    sx={{ flexGrow: 1 }}
                                >
                                    Item {n}
                                </Typography>
                                <Tooltip title="Duplicate">
                                    <IconButton
                                        size="small"
                                        aria-label={`Duplicate item ${n}`}
                                        onClick={() => add(row.key, row)}
                                    >
                                        <ContentCopyIcon fontSize="small" />
                                    </IconButton>
                                </Tooltip>
                                <Tooltip title="Remove">
                                    <IconButton
                                        size="small"
                                        aria-label={`Remove item ${n}`}
                                        onClick={() => remove(row.key)}
                                    >
                                        <DeleteOutlineIcon fontSize="small" />
                                    </IconButton>
                                </Tooltip>
                            </Stack>
                            <Grid container spacing={1.5}>
                                <Grid size={{ xs: 12, md: 5 }}>
                                    <TextField
                                        label="Description"
                                        size="small"
                                        fullWidth
                                        value={row.description}
                                        placeholder={variant?.label}
                                        onChange={(e) =>
                                            update(row.key, (r) =>
                                                editRow(r, "description", e.target.value),
                                            )
                                        }
                                        inputRef={register(row.key, "description")}
                                        error={Boolean(shown(row.key, "description"))}
                                        helperText={shown(row.key, "description")}
                                        slotProps={{
                                            htmlInput: {
                                                autoComplete: "off",
                                                ...tag(row.key, "description"),
                                            },
                                        }}
                                    />
                                </Grid>
                                <Grid size={{ xs: 4, md: 2 }}>{money("quantity", "Qty")}</Grid>
                                <Grid size={{ xs: 4, md: 2.5 }}>
                                    {money("unitPrice", "Unit price")}
                                </Grid>
                                <Grid size={{ xs: 4, md: 2.5 }}>
                                    {money("lineTotal", "Line total")}
                                </Grid>
                                <Grid size={{ xs: 12, md: 4 }}>
                                    <CategoryPicker
                                        categories={categories}
                                        value={row.categoryId}
                                        onChange={(categoryId) =>
                                            update(row.key, (r) => ({ ...r, categoryId }))
                                        }
                                        size="small"
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Category"
                                                inputRef={register(row.key, "categoryId")}
                                                inputProps={{
                                                    ...params.inputProps,
                                                    ...tag(row.key, "categoryId"),
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, md: 4 }}>
                                    <Autocomplete
                                        options={variants.filter((v) => v.active || v === variant)}
                                        value={variant}
                                        onChange={(_e, v) =>
                                            update(row.key, (r) => ({
                                                ...r,
                                                variantId: v?.id ?? null,
                                                // The product's category, unless the row has one.
                                                categoryId:
                                                    r.categoryId ??
                                                    activeId(categories, v?.categoryId ?? null),
                                            }))
                                        }
                                        getOptionLabel={(v) =>
                                            v.active ? v.label : `${v.label} (inactive)`
                                        }
                                        isOptionEqualToValue={(a, b) => a.id === b.id}
                                        autoHighlight
                                        size="small"
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Variant"
                                                inputRef={register(row.key, "variantId")}
                                                inputProps={{
                                                    ...params.inputProps,
                                                    ...tag(row.key, "variantId"),
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, md: 4 }}>
                                    <Autocomplete
                                        options={brands.filter((b) => b.active || b === brand)}
                                        value={brand}
                                        onChange={(_e, b) =>
                                            update(row.key, (r) => ({
                                                ...r,
                                                brandId: b?.id ?? null,
                                            }))
                                        }
                                        getOptionLabel={nameOf}
                                        isOptionEqualToValue={(a, b) => a.id === b.id}
                                        autoHighlight
                                        size="small"
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Brand"
                                                inputRef={register(row.key, "brandId")}
                                                inputProps={{
                                                    ...params.inputProps,
                                                    ...tag(row.key, "brandId"),
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                            </Grid>
                        </Paper>
                    );
                })}
            </Stack>

            {cleared && (
                <Alert
                    severity="info"
                    sx={{ mt: rows.length ? 1.5 : 0 }}
                    action={
                        <Button color="inherit" onClick={undoClear}>
                            Undo
                        </Button>
                    }
                >
                    Removed {cleared.length === 1 ? "1 item" : `${cleared.length} items`}.
                </Alert>
            )}

            {/* After the rows, so Tab from the last row's Brand reaches them. */}
            <Stack direction="row" spacing={1} mt={rows.length || cleared ? 1 : 0}>
                <Button
                    ref={addButton}
                    startIcon={<AddIcon />}
                    onClick={() => add(rows.at(-1)?.key)}
                >
                    Add item{" "}
                    <Typography component="span" variant="inherit" sx={{ opacity: 0.7, ml: 0.5 }}>
                        (optional)
                    </Typography>
                </Button>
                {rows.length > 0 && (
                    <Button color="inherit" onClick={clearAll}>
                        Clear items
                    </Button>
                )}
            </Stack>

            {rows.length > 0 && <AllocationSummary allocation={allocation} />}
        </Box>
    );
};

const AllocationSummary: FC<{ allocation: ItemAllocation }> = ({ allocation }) => {
    const { targetCents, allocatedCents, unallocatedCents, status } = allocation;
    let text: string;
    if (targetCents === null || unallocatedCents === null) {
        text = `Items add up to ${formatCents(allocatedCents)}. Enter the total to compare.`;
    } else if (unallocatedCents < 0) {
        text = `Items add up to ${formatCents(allocatedCents)}, ${formatCents(-unallocatedCents)} more than the ${formatCents(targetCents)} subtotal.`;
    } else {
        text = `Items cover ${formatCents(allocatedCents)} of the ${formatCents(targetCents)} subtotal; ${formatCents(unallocatedCents)} unallocated.`;
    }
    return (
        <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1}
            alignItems={{ xs: "flex-start", sm: "center" }}
            mt={1.5}
            role="status"
            aria-label="Itemization"
        >
            {status && (
                <Chip size="small" label={STATUS[status].label} color={STATUS[status].color} />
            )}
            <Typography variant="body2">{text}</Typography>
            <Typography variant="body2" color="text.secondary">
                Items never change the total, and anything left unallocated is fine to save.
            </Typography>
        </Stack>
    );
};
