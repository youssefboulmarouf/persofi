// R1-31: a draft keeps what it was saved with when that was deactivated since.
import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TransactionWorkspace } from "./TransactionWorkspace";

configure({ asyncUtilTimeout: 5000 });
jest.setTimeout(20000);

const account = (id: number, name: string, accountType: string, active: boolean) => ({
    id,
    name,
    accountType,
    currency: "CAD",
    active,
});
const named = (id: number, name: string, active: boolean) => ({ id, name, url: "", active });
const variant = (id: number, productId: number, description: string, active: boolean) => ({
    id,
    productId,
    unitSize: 1,
    unitType: "L",
    description,
    active,
});

const lists: Record<string, unknown[]> = {
    "/api/accounts": [
        account(1, "Chequing", "Debit", true),
        account(2, "Savings", "Saving", true),
        account(3, "Visa", "Credit", true),
        account(8, "Old chequing", "Debit", false),
        account(9, "Old card", "Credit", false),
        account(10, "Older card", "Credit", false),
    ],
    "/api/stores": [named(1, "Bakery", true), named(9, "Closed Mart", false)],
    "/api/persons": [named(1, "Nour", true), named(9, "Sam", false)],
    "/api/brands": [
        named(1, "Natrel", true),
        named(9, "Gone Foods", false),
        named(10, "Other Gone", false),
    ],
    "/api/categories": [{ id: 3, name: "Groceries", active: true, parentCategoryId: null }],
    "/api/products": [
        { id: 30, name: "Milk", active: true, categoryId: 3 },
        { id: 31, name: "Soda", active: false, categoryId: 3 },
    ],
    "/api/variants": [
        variant(1, 30, "2%", true),
        variant(9, 30, "Old jug", false),
        variant(10, 31, "Can", true), // Its product is inactive.
        variant(11, 30, "Never used", false),
    ],
};

const item = (overrides: object) => ({
    id: 1,
    transactionId: 5,
    description: "Something",
    quantity: 1,
    unitPrice: 4,
    lineTotal: 4,
    categoryId: null,
    variantId: null,
    brandId: null,
    ...overrides,
});
const draft = (overrides: object) => ({
    id: 5,
    date: "2026-12-01T00:00:00.000Z",
    type: "Expense",
    notes: "",
    processed: false,
    items: [],
    payAccountId: 3,
    counterpartyAccountId: null,
    storeId: null,
    personId: null,
    refundOfId: null,
    subtotal: 20,
    taxTotal: 0,
    grandTotal: 20,
    amount: 0,
    ...overrides,
});
const oldExpense = () =>
    draft({
        payAccountId: 9,
        storeId: 9,
        personId: 9,
        items: [item({ variantId: 9, brandId: 9 }), item({ id: 2, variantId: 10 })],
    });
const moving = (type: string, payAccountId: number | null, counterpartyAccountId: number) =>
    draft({ type, payAccountId, counterpartyAccountId, subtotal: 0, grandTotal: 0, amount: 50 });

let stored: any;
let writes: { method: string; path: string; body: any }[];
/** Lists that never answer. */
let held: string[];
/** Lists that fail. */
let failing: string[];

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
    writes = [];
    held = [];
    failing = [];
    window.localStorage.clear();
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const method = init?.method ?? "GET";
        if (method !== "GET") {
            writes.push({ method, path, body: JSON.parse(String(init!.body)) });
            // Refused, so the form stays as it is.
            return json(500, { code: "INTERNAL_ERROR", message: "Down" });
        }
        if (held.includes(path)) return new Promise<Response>(() => {});
        if (failing.includes(path)) return json(500, { message: "Down" });
        if (path === "/api/transactions/5") return json(200, stored);
        return json(200, lists[path] ?? []);
    });
});
afterEach(() => jest.restoreAllMocks());

function open(transaction?: object) {
    stored = transaction;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[transaction ? "/transactions/5" : "/transactions/new"]}>
                <Routes>
                    <Route path="/transactions/new" element={<TransactionWorkspace />} />
                    <Route path="/transactions/:id" element={<TransactionWorkspace />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

const picker = (name: string | RegExp, row?: number) =>
    (row ? within(screen.getByRole("group", { name: `Item ${row}` })) : screen).getByRole(
        "combobox",
        { name },
    );
const shows = async (name: string | RegExp, value: string, row?: number) => {
    await screen.findByRole("form");
    await waitFor(() => expect(picker(name, row)).toHaveValue(value));
};
const clear = (name: string | RegExp, row?: number) =>
    fireEvent.change(picker(name, row), { target: { value: "" } });
/** What a picker offers, without its headings; closes it again. */
const offered = async (name: string | RegExp, row?: number) => {
    fireEvent.mouseDown(picker(name, row));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    fireEvent.keyDown(picker(name, row), { key: "Escape" });
    return options;
};
const choose = async (name: string | RegExp, option: string, row?: number) => {
    fireEvent.mouseDown(picker(name, row));
    fireEvent.click(await screen.findByRole("option", { name: option }));
};
const save = async (button = "Save Draft") => {
    const before = writes.length;
    fireEvent.click(await screen.findByRole("button", { name: button }));
    await waitFor(() => expect(writes).toHaveLength(before + 1));
    return writes[before].body;
};

describe("an expense draft", () => {
    it.each(["Save Draft", "Save & Process"])(
        "keeps what was deactivated since, and says so: %s",
        async (button) => {
            open(oldExpense());
            await shows(/Pay account/, "Old card (inactive)");
            await shows("Store", "Closed Mart (inactive)");
            await shows("Person", "Sam (inactive)");
            await shows("Variant", "Milk — Old jug (1 L) (inactive)", 1);
            await shows("Brand", "Gone Foods (inactive)", 1);
            await shows("Variant", "Soda — Can (1 L) (inactive)", 2);
            expect(await save(button)).toMatchObject({
                payAccountId: 9,
                storeId: 9,
                personId: 9,
                items: [
                    { variantId: 9, brandId: 9 },
                    { variantId: 10, brandId: null },
                ],
            });
        },
    );

    it("offers no other inactive one, and not the kept one again once it is replaced", async () => {
        open(oldExpense());
        await shows("Brand", "Gone Foods (inactive)", 1);
        expect(await offered("Brand", 1)).toEqual(["Gone Foods (inactive)", "Natrel"]);
        expect(await offered("Brand", 2)).toEqual(["Natrel"]);
        expect(await offered("Variant", 1)).toEqual([
            "Milk — 2% (1 L)",
            "Milk — Old jug (1 L) (inactive)",
        ]);
        expect(await offered(/Pay account/)).toEqual([
            "Old card (inactive)",
            "Chequing",
            "Savings",
            "Visa",
        ]);

        await choose(/Pay account/, "Visa");
        await choose("Store", "Bakery");
        await choose("Person", "Nour");
        await choose("Variant", "Milk — 2% (1 L)", 1);
        await choose("Brand", "Natrel", 1);
        expect(await offered(/Pay account/)).toEqual(["Chequing", "Savings", "Visa"]);
        expect(await offered("Store")).toEqual(["Bakery"]);
        expect(await offered("Person")).toEqual(["Nour"]);
        expect(await offered("Variant", 1)).toEqual(["Milk — 2% (1 L)"]);
        expect(await offered("Brand", 1)).toEqual(["Natrel"]);
        expect(await save()).toMatchObject({
            payAccountId: 3,
            storeId: 1,
            personId: 1,
            items: [{ variantId: 1, brandId: 1 }, { variantId: 10 }],
        });
    });

    it("drops them when the user clears them", async () => {
        open(oldExpense());
        await shows("Store", "Closed Mart (inactive)");
        await shows("Brand", "Gone Foods (inactive)", 1);
        await shows("Variant", "Milk — Old jug (1 L) (inactive)", 1);
        clear("Store");
        clear("Person");
        clear("Variant", 1);
        clear("Brand", 1);
        expect(await save()).toMatchObject({
            storeId: null,
            personId: null,
            items: [{ variantId: null, brandId: null }, { variantId: 10 }],
        });
    });

    it("doesn't pass an inactive variant or brand on to a copy, but keeps its own", async () => {
        open(oldExpense());
        await shows("Brand", "Gone Foods (inactive)", 1);
        fireEvent.click(screen.getByRole("button", { name: "Duplicate item 1" }));
        await shows("Variant", "", 2);
        await shows("Brand", "", 2);
        expect((await save()).items).toMatchObject([
            { variantId: 9, brandId: 9 },
            { variantId: null, brandId: null },
            { variantId: 10 },
        ]);
    });

    it("copies an active variant and brand", async () => {
        open(draft({ items: [item({ variantId: 1, brandId: 1 })] }));
        await shows("Brand", "Natrel", 1);
        fireEvent.click(screen.getByRole("button", { name: "Duplicate item 1" }));
        expect((await save()).items).toMatchObject([
            { variantId: 1, brandId: 1 },
            { variantId: 1, brandId: 1 },
        ]);
    });

    it("describes an item by its variant without calling it inactive", async () => {
        open(draft({ items: [item({ description: "", variantId: 9 })] }));
        await shows("Variant", "Milk — Old jug (1 L) (inactive)", 1);
        expect((await save()).items[0].description).toBe("Milk — Old jug (1 L)");
    });

    it("keeps everything when it is saved before the lists have loaded", async () => {
        held = Object.keys(lists);
        open(oldExpense());
        expect(await save()).toMatchObject({
            payAccountId: 9,
            storeId: 9,
            personId: 9,
            items: [{ variantId: 9, brandId: 9 }, { variantId: 10 }],
        });
    });

    it("keeps what is in a list that failed to load", async () => {
        failing = ["/api/stores", "/api/persons", "/api/products", "/api/brands"];
        open(oldExpense());
        await screen.findByText(/Couldn't load stores, people, products and brands/);
        await shows(/Pay account/, "Old card (inactive)");
        expect(await save()).toMatchObject({
            storeId: 9,
            personId: 9,
            items: [{ variantId: 9, brandId: 9 }, { variantId: 10 }],
        });
    });

    it("asks for a pay account once the inactive one is cleared", async () => {
        open(oldExpense());
        await shows(/Pay account/, "Old card (inactive)");
        clear(/Pay account/);
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await waitFor(() => expect(picker(/Pay account/)).toBeInvalid());
        expect(writes).toEqual([]);
    });
});

describe("a draft between accounts", () => {
    it.each([
        ["Income", null, 8, "Deposit to", "Old chequing (inactive)"],
        ["Transfer", 8, 2, "From", "Old chequing (inactive)"],
        ["Transfer", 1, 8, "To", "Old chequing (inactive)"],
        ["Credit_Payment", 8, 3, "Pay from", "Old chequing (inactive)"],
        ["Credit_Payment", 1, 9, "Credit card", "Old card (inactive)"],
    ])("keeps an inactive account: %s from %p to %p", async (type, from, to, label, name) => {
        open(moving(type, from, to));
        await shows(new RegExp(`^${label}`), name);
        expect(await save()).toMatchObject({
            payAccountId: from,
            counterpartyAccountId: to,
            amount: 50,
        });
    });

    it("offers no other inactive account, and not the kept one again once replaced", async () => {
        open(moving("Credit_Payment", 1, 9));
        await shows(/^Credit card/, "Old card (inactive)");
        expect(await offered(/^Credit card/)).toEqual(["Old card (inactive)", "Visa"]);
        await choose(/^Credit card/, "Visa");
        expect(await offered(/^Credit card/)).toEqual(["Visa"]);
        expect(await save()).toMatchObject({ counterpartyAccountId: 3 });
    });

    it("keeps its accounts when it is saved before they have loaded", async () => {
        held = ["/api/accounts"];
        open(moving("Transfer", 1, 8));
        expect(await save()).toMatchObject({ payAccountId: 1, counterpartyAccountId: 8 });
    });
});

it("starts a new expense without a remembered account or person that is inactive", async () => {
    window.localStorage.setItem(
        "persofi.quickExpense.lastUsed",
        JSON.stringify({ payAccountId: 9, personId: 9 }),
    );
    open();
    await screen.findByRole("form");
    expect(await offered(/Pay account/)).toEqual(["Chequing", "Savings", "Visa"]);
    await shows(/Pay account/, "");
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    await shows("Person", "");
    expect(await offered("Person")).toEqual(["Nour"]);
});
