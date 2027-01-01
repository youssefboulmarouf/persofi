import { FC, useMemo } from "react";
import { Autocomplete, AutocompleteProps, Box, ListSubheader } from "@mui/material";
import { CategoryJson } from "../../model/PersofiModels";

export interface CategoryOption {
    id: number;
    label: string;
    /** The top category it is in. Two of them may have the same name, so groups go by id. */
    topId: number;
    /** The top category's name, shown as the heading. */
    heading: string;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The category's name, with its id when another one has the same name (from before R1-27). */
export const uniqueName = (category: CategoryJson, categories: CategoryJson[]) =>
    categories.some((c) => c.id !== category.id && sameName(c.name, category.name))
        ? `${category.name} (#${category.id})`
        : category.name;

/**
 * The categories under their top category, both alphabetical (R1-28). A top category that has
 * subcategories comes first in its group as "Groceries (general)". One further down shows its
 * way there: "Dairy > Cheese". One whose parent isn't in the list is a group of its own. Names
 * from before R1-27 that several categories have get their id: "Transport (#11)".
 */
export function categoryOptions(categories: CategoryJson[]): CategoryOption[] {
    const byId = new Map(categories.map((c) => [c.id, c]));
    const parents = new Set(categories.map((c) => c.parentCategoryId));
    const nameOf = (category: CategoryJson) => uniqueName(category, categories);

    return categories
        .map((category) => {
            const path = [category];
            for (;;) {
                const parent = byId.get(path[0].parentCategoryId ?? NaN);
                // Data from before R1-27 may have a loop.
                if (!parent || path.includes(parent)) break;
                path.unshift(parent);
            }
            const [top, ...below] = path;
            const heading = nameOf(top);
            const name =
                below.map(nameOf).join(" > ") ||
                (parents.has(top.id) ? `${heading} (general)` : heading);
            return {
                id: category.id,
                label: category.active ? name : `${name} (inactive)`,
                topId: top.id,
                heading,
                topName: top.name,
                isTop: below.length === 0,
            };
        })
        .sort(
            (a, b) =>
                a.topName.localeCompare(b.topName) ||
                a.topId - b.topId ||
                Number(b.isTop) - Number(a.isTop) ||
                a.label.localeCompare(b.label),
        )
        .map(({ id, label, topId, heading }) => ({ id, label, topId, heading }));
}

interface CategoryPickerProps {
    /** All of them. It offers the active ones, and the chosen one even if it is inactive. */
    categories: CategoryJson[];
    value: number | null;
    onChange: (id: number | null) => void;
    size?: "small" | "medium";
    renderInput: AutocompleteProps<CategoryOption, false, false, false>["renderInput"];
}

/** Chooses the category of an item, a product or a recurring payment. */
export const CategoryPicker: FC<CategoryPickerProps> = ({
    categories,
    value,
    onChange,
    size,
    renderInput,
}) => {
    const options = useMemo(
        () => categoryOptions(categories.filter((c) => c.active || c.id === value)),
        [categories, value],
    );
    const headings = useMemo(
        () => new Map(options.map((option) => [String(option.topId), option.heading])),
        [options],
    );
    return (
        <Autocomplete
            options={options}
            value={options.find((option) => option.id === value) ?? null}
            onChange={(_e, option) => onChange(option?.id ?? null)}
            groupBy={(option) => String(option.topId)}
            // Like MUI's own, with the heading instead of the id that groups them.
            renderGroup={({ key, group, children }) => (
                <li key={key}>
                    <ListSubheader component="div" sx={{ top: -8 }}>
                        {headings.get(group)}
                    </ListSubheader>
                    <Box component="ul" sx={{ p: 0, "& .MuiAutocomplete-option": { pl: 3 } }}>
                        {children}
                    </Box>
                </li>
            )}
            getOptionKey={(option) => option.id}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            autoHighlight
            size={size}
            renderInput={renderInput}
        />
    );
};
