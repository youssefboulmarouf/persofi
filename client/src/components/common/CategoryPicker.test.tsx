// R1-28: subcategories are grouped under their parent, which can still be chosen as "general".
import { ReactElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CategoryJson, ModalTypeEnum, RecurringPaymentJson } from "../../model/PersofiModels";
import { ProductDialog } from "../product/ProductDialog";
import { RecurringPaymentDialog } from "../recurring/RecurringPaymentDialog";
import { TransactionWorkspace } from "../transaction/workspace/TransactionWorkspace";
import { categoryOptions } from "./CategoryPicker";

const category = (
    id: number,
    name: string,
    parentCategoryId: number | null = null,
    active = true,
): CategoryJson => ({ id, name, active, parentCategoryId });

const initialCategories = [
    category(1, "Transport"),
    category(2, "Fuel", 1),
    category(3, "Groceries"),
    category(4, "Vegetables", 3),
    category(5, "Dairy", 3),
    category(6, "Other"),
    category(7, "Retired", 3, false),
];
const grouped = [
    "# Groceries",
    "Groceries (general)",
    "Dairy",
    "Vegetables",
    "# Other",
    "Other",
    "# Transport",
    "Transport (general)",
    "Fuel",
];

const shown = (list: CategoryJson[]) =>
    categoryOptions(list).map(({ heading, label }) => `${heading} | ${label}`);

describe("the options", () => {
    it("put what is further down after its way there, next to its top category", () => {
        expect(
            shown([
                category(9, "Aged", 8),
                category(8, "Cheese", 5),
                category(5, "Dairy", 3),
                category(4, "Bread", 3),
                category(3, "Groceries"),
            ]),
        ).toEqual([
            "Groceries | Groceries (general)",
            "Groceries | Bread",
            "Groceries | Dairy",
            "Groceries | Dairy > Cheese",
            "Groceries | Dairy > Cheese > Aged",
        ]);
    });

    it("keep one whose parent isn't offered, as a group of its own", () => {
        expect(shown([category(5, "Dairy", 3)])).toEqual(["Dairy | Dairy"]);
    });

    it("list every category once when old data has a loop", () => {
        const loop = [category(1, "A", 2), category(2, "B", 1), category(3, "Self", 3)];
        const ids = categoryOptions(loop).map((option) => option.id);
        expect(ids.sort()).toEqual([1, 2, 3]);
    });

    it("tell apart categories with the same name, in any case", () => {
        expect(
            shown([
                category(1, "Food"),
                category(2, "food "),
                category(3, "Bread", 2),
                category(4, "bread", 1),
                category(5, "Apples", 1),
            ]),
        ).toEqual([
            "Food (#1) | Food (#1) (general)",
            "Food (#1) | Apples",
            "Food (#1) | bread (#4)",
            "food  (#2) | food  (#2) (general)",
            "food  (#2) | Bread (#3)",
        ]);
    });
});

let writes: { path: string; body: any }[];
let draftCategory: number;
let categories: CategoryJson[];
/** Holds the category list back. */
let categoriesGate: Promise<void> | null;

const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    writes = [];
    categories = initialCategories;
    categoriesGate = null;
    window.localStorage.clear();
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/");
        if ((init?.method ?? "GET") !== "GET") {
            const body = JSON.parse(String(init!.body));
            writes.push({ path, body });
            return json({ ...body, id: body.id || 5 });
        }
        if (path === "/categories") {
            if (categoriesGate) await categoriesGate;
            return json(categories);
        }
        if (path === "/accounts") {
            const account = { accountType: "Credit", currency: "CAD", active: true };
            return json([{ id: 1, name: "Visa", ...account }]);
        }
        if (path === "/transactions/5") {
            return json({
                id: 5,
                date: "2026-12-01T00:00:00.000Z",
                type: "Expense",
                notes: "",
                processed: false,
                items: [
                    {
                        id: 8,
                        description: "Food",
                        quantity: 1,
                        unitPrice: 20,
                        lineTotal: 20,
                        categoryId: draftCategory,
                        variantId: null,
                        brandId: null,
                    },
                ],
                payAccountId: 1,
                counterpartyAccountId: null,
                storeId: null,
                personId: null,
                refundOfId: null,
                subtotal: 20,
                taxTotal: 0,
                grandTotal: 20,
                amount: 0,
            });
        }
        return json([]);
    });
});
afterEach(() => jest.restoreAllMocks());

const show = (element: ReactElement, path = "/") =>
    render(
        <QueryClientProvider
            client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
            <MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>
        </QueryClientProvider>,
    );

const payment = (categoryId: number): RecurringPaymentJson => ({
    id: 4,
    name: "Basket",
    amount: 30,
    dayOfMonth: 5,
    startMonth: "2026-01",
    active: true,
    payAccountId: 1,
    storeId: null,
    personId: null,
    categoryId,
    notes: null,
    skippedMonths: [],
});

interface Form {
    open: (categoryId: number) => void;
    picker: () => HTMLElement;
    save: string;
    /** The category a save sent. */
    saved: (body: any) => number | null;
}
const byLabel = () => screen.getByRole("combobox", { name: "Category" });
const forms: Record<string, Form> = {
    "a transaction item": {
        open: (categoryId) => {
            draftCategory = categoryId;
            show(
                <Routes>
                    <Route path="/transactions/:id" element={<TransactionWorkspace />} />
                </Routes>,
                "/transactions/5",
            );
        },
        picker: byLabel,
        save: "Save Draft",
        saved: (body) => body.items[0].categoryId,
    },
    "a product": {
        open: (categoryId) =>
            void show(
                <ProductDialog
                    selectedProduct={{
                        id: 5,
                        name: "Milk",
                        active: true,
                        categoryId,
                        variants: [],
                    }}
                    dialogType={ModalTypeEnum.UPDATE}
                    openDialog
                    closeDialog={() => undefined}
                />,
            ),
        picker: () => screen.getByRole("combobox"),
        save: "Update Product",
        saved: (body) => body.categoryId,
    },
    "a recurring payment": {
        open: (categoryId) =>
            void show(
                <RecurringPaymentDialog payment={payment(categoryId)} onClose={() => undefined} />,
            ),
        picker: byLabel,
        save: "Save",
        saved: (body) => body.categoryId,
    },
};

/** Headings (after "#") and options of the open list, top to bottom. */
const entries = () =>
    within(screen.getByRole("listbox"))
        .getAllByText(/\S/)
        .map((el) =>
            el.getAttribute("role") === "option" ? el.textContent : `# ${el.textContent}`,
        );

describe.each(Object.entries(forms))("the picker of %s", (_name, form) => {
    const opened = async (categoryId: number, label: string) => {
        form.open(categoryId);
        await waitFor(() => expect(form.picker()).toHaveValue(label));
    };
    const save = async () => {
        fireEvent.click(screen.getByRole("button", { name: form.save }));
        await waitFor(() => expect(writes).toHaveLength(1));
        return form.saved(writes[0].body);
    };

    it("groups the active categories, each parent first as general", async () => {
        await opened(5, "Dairy");
        fireEvent.mouseDown(form.picker());
        expect(entries()).toEqual(grouped);
    });

    it("keeps a parent saved earlier", async () => {
        await opened(3, "Groceries (general)");
        expect(await save()).toBe(3);
    });

    it("can choose a parent", async () => {
        await opened(5, "Dairy");
        userEvent.clear(form.picker());
        userEvent.type(form.picker(), "groc");
        await screen.findByRole("option", { name: "Groceries (general)" });
        userEvent.type(form.picker(), "{enter}");
        expect(form.picker()).toHaveValue("Groceries (general)");
        expect(await save()).toBe(3);
    });

    const retire = (...ids: number[]) =>
        (categories = initialCategories.map((c) =>
            ids.includes(c.id) ? { ...c, active: false } : c,
        ));

    it.each([
        ["parent", 3, "Groceries (general) (inactive)"],
        ["subcategory", 5, "Dairy (inactive)"],
    ])("keeps a %s that was deactivated since, and says so", async (_kind, id, label) => {
        retire(id);
        await opened(id, label);
        expect(await save()).toBe(id);
    });

    it("can replace an inactive one, which isn't offered again", async () => {
        retire(5);
        await opened(5, "Dairy (inactive)");
        userEvent.clear(form.picker());
        userEvent.type(form.picker(), "veg");
        await screen.findByRole("option", { name: "Vegetables" });
        userEvent.type(form.picker(), "{enter}");
        fireEvent.mouseDown(form.picker());
        expect(entries()).toEqual(grouped.filter((entry) => entry !== "Dairy"));
        fireEvent.keyDown(form.picker(), { key: "Escape" });
        expect(await save()).toBe(4);
    });

    it("keeps two parents with the same name apart, and saves the right one", async () => {
        categories = [
            category(1, "Transport"),
            category(2, "Fuel", 1),
            category(11, "Transport"),
            category(12, "Train", 11),
        ];
        await opened(2, "Fuel");
        fireEvent.mouseDown(form.picker());
        expect(entries()).toEqual([
            "# Transport (#1)",
            "Transport (#1) (general)",
            "Fuel",
            "# Transport (#11)",
            "Transport (#11) (general)",
            "Train",
        ]);
        fireEvent.click(screen.getByRole("option", { name: "Transport (#11) (general)" }));
        expect(form.picker()).toHaveValue("Transport (#11) (general)");
        expect(await save()).toBe(11);
    });
});

it.each(["a transaction item", "a recurring payment"])(
    "clears the inactive category of %s only when asked to",
    async (name) => {
        categories = initialCategories.map((c) => (c.id === 5 ? { ...c, active: false } : c));
        forms[name].open(5);
        await waitFor(() => expect(byLabel()).toHaveValue("Dairy (inactive)"));
        userEvent.clear(byLabel());
        fireEvent.click(screen.getByRole("button", { name: forms[name].save }));
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(forms[name].saved(writes[0].body)).toBeNull();
    },
);

describe("a transaction item", () => {
    const item = forms["a transaction item"];

    it("keeps its category when the draft is saved before the list has loaded", async () => {
        let release!: () => void;
        categoriesGate = new Promise<void>((resolve) => (release = resolve));
        item.open(7);
        await waitFor(() => expect(byLabel()).toBeInTheDocument());
        expect(byLabel()).toHaveValue("");
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(item.saved(writes[0].body)).toBe(7);
        release();
    });

    it("doesn't pass an inactive category on to a copy, but keeps its own", async () => {
        item.open(7);
        await waitFor(() => expect(byLabel()).toHaveValue("Retired (inactive)"));
        fireEvent.click(screen.getByRole("button", { name: "Duplicate item 1" }));
        const pickers = screen.getAllByRole("combobox", { name: "Category" });
        expect(pickers.map((p) => (p as HTMLInputElement).value)).toEqual([
            "Retired (inactive)",
            "",
        ]);
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(writes[0].body.items.map((i: any) => i.categoryId)).toEqual([7, null]);
    });
});
