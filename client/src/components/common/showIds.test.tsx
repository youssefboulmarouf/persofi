// R1-32: ids are hidden until asked for, in every table, and never in a form.
import { ReactElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Accounts } from "../account/Accounts";
import { Brands } from "../brand/Brands";
import { Categories } from "../category/Categories";
import { CategoryDialog } from "../category/CategoryDialog";
import { Persons } from "../person/Persons";
import { Products } from "../product/Products";
import { Stores } from "../store/Stores";
import { Transactions } from "../transaction/Transactions";
import { ModalTypeEnum } from "../../model/PersofiModels";
import { setShowIds } from "./showIds";

const KEY = "persofi.tables.showIds";
const named = { id: 7001, name: "Entry", url: "", active: true };
const category = (id: number, name: string) => ({
    id,
    name,
    active: true,
    parentCategoryId: null as number | null,
});
// Inside the page's default "from the first of this month" filter.
const date = `${new Date().getFullYear() + 1}-03-10T00:00:00.000Z`;
const lists: Record<string, unknown[]> = {
    accounts: [{ ...named, accountType: "Debit", currency: "CAD" }],
    brands: [named],
    persons: [named],
    stores: [named],
    categories: [category(7001, "Entry"), category(7002, "Twice"), category(7003, "twice ")],
    products: [{ ...named, categoryId: 7001 }],
    variants: [
        { id: 8001, productId: 7001, unitSize: 1, unitType: "L", description: "", active: true },
    ],
    transactions: [
        {
            id: 7001,
            date,
            type: "Refund",
            notes: "Entry",
            processed: true,
            items: [],
            payAccountId: null,
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: 6001,
            subtotal: 1,
            taxTotal: 0,
            grandTotal: 1,
            amount: 0,
        },
    ],
};

beforeEach(() => {
    setShowIds(false);
    window.localStorage.clear();
    jest.spyOn(global, "fetch").mockImplementation(async (input) => {
        const name = String(input).replace(/^.*\/api\//, "");
        return new Response(JSON.stringify(lists[name] ?? []), {
            headers: { "Content-Type": "application/json" },
        });
    });
});
afterEach(() => jest.restoreAllMocks());

function open(element: ReactElement) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter>{element}</MemoryRouter>
        </QueryClientProvider>,
    );
}
const checkbox = () => screen.findByRole("checkbox", { name: "Show ids" });
const idHeadings = () => screen.queryAllByRole("columnheader", { name: /\bid$/i });
/** Cells of the row with the entry, to compare with its headings. */
const entryCells = () => {
    const row = screen
        .getAllByRole("row")
        .find((r) => within(r).queryAllByRole("cell", { name: "Entry" }).length > 0)!;
    return within(row).getAllByRole("cell");
};

const pages: [string, ReactElement][] = [
    ["accounts", <Accounts />],
    ["brands", <Brands />],
    ["categories", <Categories />],
    ["persons", <Persons />],
    ["products", <Products />],
    ["stores", <Stores />],
    ["transactions", <Transactions />],
];

describe.each(pages)("the %s table", (_name, page) => {
    it("shows ids only while the box is checked, with every cell under its heading", async () => {
        open(page);
        expect(await checkbox()).not.toBeChecked();
        expect(idHeadings()).toHaveLength(0);
        expect(screen.queryByText("7001")).not.toBeInTheDocument();
        const headings = screen.getAllByRole("columnheader").length;
        expect(entryCells()).toHaveLength(headings);

        fireEvent.click(await checkbox());
        expect(idHeadings()).toHaveLength(1);
        expect(screen.getByRole("cell", { name: "7001" })).toBeInTheDocument();
        expect(entryCells()).toHaveLength(headings + 1);

        fireEvent.click(await checkbox());
        expect(idHeadings()).toHaveLength(0);
        expect(screen.queryByText("7001")).not.toBeInTheDocument();
    });
});

it("does the same for variants", async () => {
    open(<Products />);
    await checkbox();
    fireEvent.click(screen.getAllByTestId("KeyboardArrowDownIcon")[0]);
    await screen.findByText("Unit Size");
    expect(screen.queryByText("8001")).not.toBeInTheDocument();
    fireEvent.click(await checkbox());
    expect(screen.getByText("Variation Id")).toBeInTheDocument();
    expect(screen.getByText("8001")).toBeInTheDocument();
});

it("does the same for the expense a refund is of", async () => {
    open(<Transactions />);
    await checkbox();
    expect(screen.getByRole("cell", { name: "Refund" })).toBeInTheDocument();
    fireEvent.click(await checkbox());
    expect(screen.getByRole("cell", { name: "Refund [6001]" })).toBeInTheDocument();
});

describe("the choice", () => {
    it("applies to the other tables, and is remembered", async () => {
        const { unmount } = open(<Brands />);
        fireEvent.click(await checkbox());
        expect(window.localStorage.getItem(KEY)).toBe("true");
        unmount();
        open(<Stores />);
        expect(await checkbox()).toBeChecked();
        expect(screen.getByRole("cell", { name: "7001" })).toBeInTheDocument();
    });

    it("is read from storage when the page opens", async () => {
        window.localStorage.setItem(KEY, "true");
        open(<Brands />);
        expect(await checkbox()).toBeChecked();
    });

    it("still works when storage is blocked", async () => {
        const blocked = () => {
            throw new Error("SecurityError");
        };
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
        open(<Brands />);
        expect(await checkbox()).not.toBeChecked();
        fireEvent.click(await checkbox());
        expect(screen.getByRole("cell", { name: "7001" })).toBeInTheDocument();
    });
});

describe("forms", () => {
    it.each([
        ["accounts", <Accounts />],
        ["persons", <Persons />],
    ])("have no id field: %s", async (_name, page) => {
        setShowIds(true); // Not even then.
        open(page);
        await checkbox();
        const buttons = within(screen.getByRole("row", { name: /Entry/ }));
        fireEvent.click(buttons.getByTestId("EditIcon"));
        const dialog = within(await screen.findByRole("dialog"));
        expect(dialog.getByDisplayValue("Entry")).toBeInTheDocument();
        expect(dialog.queryByText(/^id$/i)).not.toBeInTheDocument();
        expect(dialog.queryByDisplayValue("7001")).not.toBeInTheDocument();
    });

    it("list parent categories by name, with the id only when several have that name", async () => {
        open(
            <CategoryDialog
                selectedCategory={category(0, "")}
                dialogType={ModalTypeEnum.ADD}
                openDialog
                closeDialog={() => {}}
            />,
        );
        // Wait for the categories to load.
        fireEvent.mouseDown(screen.getByRole("combobox"));
        await screen.findByRole("option", { name: "Entry" });
        expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
            "No Parent",
            "Entry",
            "Twice (#7002)",
            "twice  (#7003)",
        ]);
    });
});
