import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceReferencesProvider } from "./workspaceReferences";
import { QuickExpenseForm } from "./QuickExpenseForm";
import { todayLocal } from "./quickExpense";
import { AccountTypeEnum, CurrencyEnum } from "../../../model/PersofiModels";

const accounts = [
    {
        id: 2,
        name: "Visa",
        accountType: AccountTypeEnum.CREDIT,
        currency: CurrencyEnum.CAD,
        active: true,
    },
    {
        id: 1,
        name: "Chequing",
        accountType: AccountTypeEnum.DEBIT,
        currency: CurrencyEnum.CAD,
        active: true,
    },
    {
        id: 9,
        name: "Old card",
        accountType: AccountTypeEnum.CREDIT,
        currency: CurrencyEnum.CAD,
        active: false,
    },
];
const stores = [
    { id: 7, name: "Corner Market", url: "", active: true },
    { id: 8, name: "Bakery", url: "", active: true },
];
const persons = [{ id: 4, name: "Nour", active: true }];
const categories = [
    { id: 3, name: "Groceries", active: true, parentCategoryId: null },
    { id: 12, name: "Household", active: true, parentCategoryId: null },
    { id: 13, name: "Retired", active: false, parentCategoryId: null },
];
const products = [{ id: 30, name: "Milk", active: true, categoryId: 3 }];
const variants = [
    { id: 5, productId: 30, unitSize: 1, unitType: "L", description: "2%", active: true },
    { id: 6, productId: 30, unitSize: 4, unitType: "L", description: "Old jug", active: false },
];
const brands = [{ id: 6, name: "Natrel", url: "", active: true }];
const REMEMBERED_KEY = "persofi.quickExpense.lastUsed";
/** What GET /api/transactions returns; recent accounts and stores are ranked from it. */
let transactionsList: unknown[];

interface Sent {
    method: string;
    path: string;
    body: unknown;
    key: string | null;
}
let sent: Sent[];
let createReply: () => Promise<Response>;
/** Status for each list the form loads; anything but 200 makes that load fail. */
let listStatus: Record<string, number>;
/** A list whose load is held here waits until the test resolves the promise. */
let heldLists: Partial<Record<string, Promise<void>>>;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
    sent = [];
    listStatus = {};
    heldLists = {};
    transactionsList = [];
    window.localStorage.clear();
    createReply = async () => json(201, { id: 77 });
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const method = init?.method ?? "GET";
        sent.push({
            method,
            path,
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            key: (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ?? null,
        });
        if (method === "POST" && path === "/api/transactions") return createReply();
        if (heldLists[path]) await heldLists[path];
        const failed = listStatus[path] && listStatus[path] !== 200;
        if (failed) return json(listStatus[path], { message: "Database unavailable" });
        if (path === "/api/accounts") return json(200, accounts);
        if (path === "/api/stores") return json(200, stores);
        if (path === "/api/persons") return json(200, persons);
        if (path === "/api/categories") return json(200, categories);
        if (path === "/api/products") return json(200, products);
        if (path === "/api/variants") return json(200, variants);
        if (path === "/api/brands") return json(200, brands);
        if (path === "/api/transactions") return json(200, transactionsList);
        return json(200, []);
    });
});
afterEach(() => jest.restoreAllMocks());

const posts = () => sent.filter((r) => r.method === "POST");

const Location = () => <div data-testid="location">{useLocation().pathname}</div>;

function renderForm() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={["/transactions/new"]}>
                <Routes>
                    <Route
                        path="/transactions/new"
                        element={
                            <WorkspaceReferencesProvider>
                                <QuickExpenseForm />
                            </WorkspaceReferencesProvider>
                        }
                    />
                    <Route path="/transactions/:id" element={<p>Saved transaction page</p>} />
                </Routes>
                <Location />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

const payAccount = () => screen.getByRole("combobox", { name: /Pay account/ });
const total = () => screen.getByRole("textbox", { name: /Total/ });

/** Picks an account with the keyboard: type to filter, then Enter on the highlighted option. */
async function chooseAccount(name: string) {
    await screen.findByText("Save Draft"); // rendered
    userEvent.type(payAccount(), name.slice(0, 3));
    await screen.findByRole("option", { name });
    userEvent.type(payAccount(), "{enter}");
}

it("starts with today's date and the cursor in the first empty required field", async () => {
    renderForm();
    expect(screen.getByLabelText(/Date/)).toHaveValue(todayLocal());
    await waitFor(() => expect(payAccount()).toHaveFocus());
});

it("lists only active accounts, alphabetically", async () => {
    renderForm();
    fireEvent.mouseDown(payAccount());
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Chequing", "Visa"]);
});

it("keeps store, person, tax and notes under More details, collapsed at first", async () => {
    renderForm();
    const toggle = screen.getByRole("button", { name: /More details/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: "Tax" })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "Tax" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Store" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Person" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Notes" })).toBeVisible();
    // Category is per item (R1-15): a transaction has no category of its own.
    expect(screen.queryByRole("combobox", { name: /Category/ })).not.toBeInTheDocument();
});

it("shows the derived subtotal as total − tax, never as an input", async () => {
    renderForm();
    userEvent.type(total(), "21.50");
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    expect(screen.getByLabelText("Subtotal")).toHaveTextContent("21.50");
    userEvent.type(screen.getByRole("textbox", { name: "Tax" }), "1.75");
    expect(screen.getByLabelText("Subtotal")).toHaveTextContent("19.75");
    expect(screen.queryByRole("textbox", { name: /Subtotal/ })).not.toBeInTheDocument();
});

it("refuses to save without the required fields, says why, and sends nothing", async () => {
    renderForm();
    await screen.findByText("Save Draft");
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

    expect(await screen.findByText("Choose the account you paid with")).toBeInTheDocument();
    expect(screen.getByText("Enter the total")).toBeInTheDocument();
    await waitFor(() => expect(payAccount()).toHaveFocus());
    expect(posts()).toEqual([]);
});

it("rejects tax that isn't below the total on the tax field, opening the details to show it", async () => {
    renderForm();
    await chooseAccount("Visa");
    userEvent.type(total(), "10");
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    userEvent.type(screen.getByRole("textbox", { name: "Tax" }), "10");
    fireEvent.click(screen.getByRole("button", { name: /More details/ })); // collapse again

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    expect(await screen.findByText("Tax must be less than the total")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Tax" })).toHaveFocus());
    expect(posts()).toEqual([]);
});

it("can be filled in and saved with the keyboard alone", async () => {
    renderForm();
    await waitFor(() => expect(payAccount()).toHaveFocus());

    await chooseAccount("Visa");
    // Enter in the open picker chose the account; it did not submit the form.
    expect(payAccount()).toHaveValue("Visa");
    expect(posts()).toEqual([]);

    userEvent.tab();
    expect(total()).toHaveFocus();
    userEvent.type(total(), "21.50{enter}");

    await waitFor(() =>
        expect(screen.getByTestId("location")).toHaveTextContent("/transactions/77"),
    );
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toMatchObject({
        path: "/api/transactions",
        body: {
            type: "Expense",
            date: `${todayLocal()}T00:00:00.000Z`,
            payAccountId: 2,
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: null,
            processed: false,
            grandTotal: 21.5,
            taxTotal: 0,
            subtotal: 21.5,
            amount: 0,
            items: [], // never a summary item
        },
    });
});

it("sends the optional details and the split total when they are filled in", async () => {
    renderForm();
    await chooseAccount("Chequing");
    userEvent.type(total(), "19.99");
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    const store = screen.getByRole("combobox", { name: "Store" });
    userEvent.type(store, "Cor");
    await screen.findByRole("option", { name: "Corner Market" });
    userEvent.type(store, "{enter}");
    expect(store).toHaveValue("Corner Market");
    userEvent.type(screen.getByRole("textbox", { name: "Tax" }), "2.60");
    userEvent.type(screen.getByRole("textbox", { name: "Notes" }), "  bread and milk ");
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({
        payAccountId: 1,
        storeId: 7,
        grandTotal: 19.99,
        taxTotal: 2.6,
        subtotal: 17.39,
        notes: "bread and milk",
        items: [],
    });
}, 20000); // many keystrokes through MUI inputs; slow on a busy machine

it("keeps what was typed and shows the server's reason when saving fails, then can retry", async () => {
    createReply = async () =>
        json(400, {
            code: "VALIDATION_ERROR",
            field: "payAccountId",
            message: "Pay account does not exist",
        });
    renderForm();
    await chooseAccount("Visa");
    userEvent.type(total(), "12.00");
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

    // As a form-level message, and next to the field the server named (R1-17), which gets focus.
    expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
        "Pay account does not exist",
    );
    expect(payAccount()).toHaveAccessibleDescription("Pay account does not exist");
    await waitFor(() => expect(payAccount()).toHaveFocus());
    expect(total()).toHaveValue("12.00");
    expect(payAccount()).toHaveValue("Visa");
    expect(screen.getByTestId("location")).toHaveTextContent("/transactions/new");
    expect(screen.getByRole("button", { name: "Save Draft" })).toBeEnabled();

    createReply = async () => json(201, { id: 78 });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() =>
        expect(screen.getByTestId("location")).toHaveTextContent("/transactions/78"),
    );
    // The retry is the same submission, so it carries the same key.
    expect(posts()).toHaveLength(2);
    expect(posts()[1].key).toBe(posts()[0].key);
});

it("sends one request however often Save is pressed while saving", async () => {
    let finish!: () => void;
    createReply = () =>
        new Promise<Response>((resolve) => {
            finish = () => resolve(json(201, { id: 79 }));
        });
    renderForm();
    await chooseAccount("Visa");
    userEvent.type(total(), "5");
    // Three submits in the same tick, before React re-renders with the saving state.
    const form = screen.getByRole("form", { name: "Quick expense" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.submit(form);

    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect(saving).toBeDisabled();
    fireEvent.submit(form);
    // A second request would start on a later tick; give it the chance before counting.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts()).toHaveLength(1);

    finish();
    await waitFor(() =>
        expect(screen.getByTestId("location")).toHaveTextContent("/transactions/79"),
    );
});

it("says when accounts can't be loaded, instead of an empty picker, and retries", async () => {
    listStatus["/api/accounts"] = 500;
    renderForm();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load accounts.");
    expect(alert).toHaveTextContent("can't be saved until they load");

    listStatus["/api/accounts"] = 200;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    fireEvent.mouseDown(payAccount());
    expect(await screen.findByRole("option", { name: "Visa" })).toBeInTheDocument();
});

it("warns when optional lists can't be loaded, while the expense can still be saved", async () => {
    listStatus["/api/stores"] = 500;
    listStatus["/api/persons"] = 500;
    renderForm();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
        "Couldn't load stores and people. The other fields still work.",
    );

    await chooseAccount("Visa");
    userEvent.type(total(), "4.25{enter}");
    await waitFor(() => expect(posts()).toHaveLength(1));
});

describe("remembered defaults (R1-14)", () => {
    it("starts with the last saved pay account and person, and the cursor in Total", async () => {
        window.localStorage.setItem(
            REMEMBERED_KEY,
            JSON.stringify({ payAccountId: 2, personId: 4 }),
        );
        renderForm();
        await waitFor(() => expect(payAccount()).toHaveValue("Visa"));
        expect(total()).toHaveFocus();
        expect(
            screen.getByRole("button", { name: /More details \(filled in\)/ }),
        ).toBeInTheDocument();

        userEvent.type(total(), "3.10{enter}");
        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toMatchObject({ payAccountId: 2, personId: 4 });
    });

    it("drops a remembered account or person that is no longer active or no longer exists", async () => {
        window.localStorage.setItem(
            REMEMBERED_KEY,
            JSON.stringify({ payAccountId: 9, personId: 404 }),
        );
        renderForm();
        await screen.findByText("Save Draft");
        await waitFor(() => expect(sent.some((r) => r.path === "/api/accounts")).toBe(true));
        await waitFor(() => expect(sent.some((r) => r.path === "/api/persons")).toBe(true));
        expect(payAccount()).toHaveValue("");
        // The person is dropped too, so the details no longer count as filled in.
        expect(await screen.findByRole("button", { name: "More details" })).toBeInTheDocument();

        userEvent.type(total(), "3.10");
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        expect(await screen.findByText("Choose the account you paid with")).toBeInTheDocument();
        expect(posts()).toEqual([]);
    });

    it("doesn't send a remembered account or person before their lists confirm them", async () => {
        window.localStorage.setItem(
            REMEMBERED_KEY,
            JSON.stringify({ payAccountId: 2, personId: 4 }),
        );
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        heldLists["/api/accounts"] = held;
        heldLists["/api/persons"] = held;
        renderForm();
        await screen.findByText("Save Draft");
        expect(payAccount()).toHaveValue("");

        userEvent.type(total(), "3.10");
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        expect(await screen.findByText("Choose the account you paid with")).toBeInTheDocument();
        expect(posts()).toEqual([]);

        // Once the lists load and confirm both, the same entry saves with them.
        release();
        await waitFor(() => expect(payAccount()).toHaveValue("Visa"));
        expect(
            await screen.findByRole("button", { name: /More details \(filled in\)/ }),
        ).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toMatchObject({ payAccountId: 2, personId: 4 });
    });

    it("doesn't send a remembered account or person whose list failed to load", async () => {
        window.localStorage.setItem(
            REMEMBERED_KEY,
            JSON.stringify({ payAccountId: 2, personId: 4 }),
        );
        listStatus["/api/accounts"] = 500;
        listStatus["/api/persons"] = 500;
        renderForm();
        expect(await screen.findByText(/Couldn't load accounts and people/)).toBeInTheDocument();
        expect(payAccount()).toHaveValue("");

        // Saving is disabled with the reason next to the buttons, so nothing can be sent.
        userEvent.type(total(), "3.10");
        expect(screen.getByRole("button", { name: "Save Draft" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Save & Process" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Save Draft" })).toHaveAccessibleDescription(
            "Accounts couldn't load, so it can't be saved yet. Retry above.",
        );
        fireEvent.submit(screen.getByRole("form", { name: "Quick expense" }));
        expect(await screen.findByText("Choose the account you paid with")).toBeInTheDocument();
        expect(posts()).toEqual([]);

        // Accounts come back but people still fail: the account is sent, the person isn't.
        listStatus["/api/accounts"] = 200;
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(payAccount()).toHaveValue("Visa"));
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toMatchObject({ payAccountId: 2, personId: null });
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/77"),
        );
        expect(JSON.parse(window.localStorage.getItem(REMEMBERED_KEY)!)).toEqual({
            payAccountId: 2,
            personId: null,
        });
    });

    it("remembers the account and person of a successful save, and nothing from a failed one", async () => {
        createReply = async () => json(500, { message: "Database unavailable" });
        renderForm();
        await chooseAccount("Chequing");
        userEvent.type(total(), "8{enter}");
        expect(await screen.findByText("Database unavailable")).toBeInTheDocument();
        expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();

        createReply = async () => json(201, { id: 80 });
        fireEvent.click(screen.getByRole("button", { name: /More details/ }));
        const person = screen.getByRole("combobox", { name: "Person" });
        userEvent.type(person, "Nou");
        await screen.findByRole("option", { name: "Nour" });
        userEvent.type(person, "{enter}");
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/80"),
        );
        expect(JSON.parse(window.localStorage.getItem(REMEMBERED_KEY)!)).toEqual({
            payAccountId: 1,
            personId: 4,
        });
    });

    it("still works when storage is blocked", async () => {
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("SecurityError");
        });
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("SecurityError");
        });
        renderForm();
        await chooseAccount("Visa");
        userEvent.type(total(), "2{enter}");
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/77"),
        );
    });
});

describe("recent ranking (R1-14)", () => {
    const recent = (id: number, date: string, payAccountId: number, storeId: number | null) => ({
        id,
        date: `${date}T00:00:00.000Z`,
        type: "Expense",
        payAccountId,
        storeId,
    });

    /** Option and group-header texts of the open listbox, top to bottom. */
    const listboxEntries = () =>
        within(screen.getByRole("listbox"))
            .getAllByText(/\S/)
            .map((el) =>
                el.getAttribute("role") === "option" ? el.textContent : `# ${el.textContent}`,
            );

    it("lists recently used accounts above the rest, which stay alphabetical", async () => {
        transactionsList = [recent(1, "2026-11-01", 1, null), recent(2, "2026-12-01", 2, null)];
        renderForm();
        await waitFor(() => expect(sent.some((r) => r.path === "/api/transactions")).toBe(true));
        fireEvent.mouseDown(payAccount());
        await screen.findByRole("option", { name: "Visa" });
        expect(listboxEntries()).toEqual(["# Recent", "Visa", "Chequing"]);
    });

    it("lists recently used stores above the rest", async () => {
        transactionsList = [recent(1, "2026-12-01", 2, 7)];
        renderForm();
        fireEvent.click(screen.getByRole("button", { name: /More details/ }));
        await waitFor(() => expect(sent.some((r) => r.path === "/api/transactions")).toBe(true));
        fireEvent.mouseDown(screen.getByRole("combobox", { name: "Store" }));
        await screen.findByRole("option", { name: "Corner Market" });
        expect(listboxEntries()).toEqual(["# Recent", "Corner Market", "# All stores", "Bakery"]);
    });

    it("stays alphabetical when nothing is recent", async () => {
        renderForm();
        fireEvent.mouseDown(payAccount());
        await screen.findByRole("option", { name: "Visa" });
        expect(listboxEntries()).toEqual(["# All accounts", "Chequing", "Visa"]);
    });
});

describe("item rows (R1-15)", () => {
    // Many keystrokes through MUI inputs each; on a busy machine they pass 5 s.
    const SLOW = 20000;
    const item = (n: number) => within(screen.getByRole("group", { name: `Item ${n}` }));
    const field = (n: number, name: string) => item(n).getByRole("textbox", { name });
    const picker = (n: number, name: string) => item(n).getByRole("combobox", { name });
    const itemization = () => screen.getByRole("status", { name: "Itemization" });
    const addItem = () =>
        fireEvent.click(screen.getByRole("button", { name: "Add item (optional)" }));
    async function pick(n: number, name: string, typed: string, option: string) {
        userEvent.type(picker(n, name), typed);
        await screen.findByRole("option", { name: option });
        userEvent.type(picker(n, name), "{enter}");
    }
    async function startExpense(totalText: string) {
        renderForm();
        await chooseAccount("Visa");
        userEvent.type(total(), totalText);
    }

    it(
        "starts with no rows: itemization is optional",
        async () => {
            renderForm();
            await screen.findByText("Save Draft");
            expect(screen.queryByRole("group", { name: /Item/ })).not.toBeInTheDocument();
            expect(screen.queryByRole("status", { name: "Itemization" })).not.toBeInTheDocument();
            // Just the button, labelled optional; no separate "Items" heading.
            expect(screen.getByRole("button", { name: "Add item (optional)" })).toBeInTheDocument();
            expect(screen.queryByRole("heading", { name: /Items/ })).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "recalculates line totals as you type and shows allocated, unallocated and status",
        async () => {
            await startExpense("21.50");
            fireEvent.click(screen.getByRole("button", { name: "More details" }));
            userEvent.type(screen.getByRole("textbox", { name: "Tax" }), "1.50"); // subtotal 20.00
            addItem();
            expect(field(1, "Description")).toHaveFocus();
            expect(itemization()).toHaveTextContent("Not itemized");

            userEvent.type(field(1, "Unit price"), "3.25");
            expect(field(1, "Line total")).toHaveValue("3.25");
            userEvent.clear(field(1, "Qty"));
            userEvent.type(field(1, "Qty"), "2");
            expect(field(1, "Line total")).toHaveValue("6.50");
            expect(itemization()).toHaveTextContent("Partly itemized");
            expect(itemization()).toHaveTextContent(
                "Items cover 6.50 of the 20.00 subtotal; 13.50 unallocated.",
            );

            // Typing a line total works out the unit price instead.
            addItem();
            userEvent.clear(field(2, "Qty"));
            userEvent.type(field(2, "Qty"), "0.45");
            userEvent.type(field(2, "Line total"), "13.50");
            expect(field(2, "Unit price")).toHaveValue("30.00");
            expect(itemization()).toHaveTextContent("Fully itemized");
            expect(itemization()).toHaveTextContent("0.00 unallocated");
        },
        SLOW,
    );

    it(
        "marks items over the subtotal, or a line total that isn't qty × price, for review",
        async () => {
            await startExpense("10");
            addItem();
            userEvent.type(field(1, "Description"), "Soap");
            userEvent.clear(field(1, "Qty"));
            userEvent.type(field(1, "Qty"), "3");
            userEvent.type(field(1, "Line total"), "10"); // 3 × 3.33 = 9.99
            expect(field(1, "Unit price")).toHaveValue("3.33");
            expect(item(1).getByText("≠ qty × price: review")).toBeInTheDocument();
            expect(itemization()).toHaveTextContent("Needs review");

            userEvent.clear(field(1, "Qty"));
            userEvent.type(field(1, "Qty"), "1");
            addItem();
            userEvent.type(field(2, "Description"), "Sponge");
            userEvent.type(field(2, "Unit price"), "2");
            expect(itemization()).toHaveTextContent("Needs review");
            expect(itemization()).toHaveTextContent(
                "Items add up to 12.00, 2.00 more than the 10.00 subtotal.",
            );
        },
        SLOW,
    );

    it(
        "sends the rows with the expense: raw descriptions kept, picks included, total unchanged",
        async () => {
            await startExpense("30");
            addItem();
            userEvent.type(field(1, "Description"), "MYSTERY SKU 4471");
            userEvent.type(field(1, "Unit price"), "4.99");
            await pick(1, "Category", "Hou", "Household");

            addItem();
            await pick(2, "Variant", "Mil", "Milk — 2% (1 L)");
            // The variant's product brings its category, and the description falls back to it.
            expect(picker(2, "Category")).toHaveValue("Groceries");
            expect(field(2, "Description")).toHaveAttribute("placeholder", "Milk — 2% (1 L)");
            await pick(2, "Brand", "Nat", "Natrel");
            userEvent.type(field(2, "Unit price"), "5.49");
            addItem(); // left blank: ignored
            expect(itemization()).toHaveTextContent("19.52 unallocated"); // never blocks Save

            fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
            await waitFor(() => expect(posts()).toHaveLength(1));
            expect(posts()[0].body).toMatchObject({
                grandTotal: 30,
                subtotal: 30,
                taxTotal: 0,
                items: [
                    {
                        id: 0,
                        description: "MYSTERY SKU 4471",
                        quantity: 1,
                        unitPrice: 4.99,
                        lineTotal: 4.99,
                        categoryId: 12,
                        variantId: null,
                        brandId: null,
                    },
                    {
                        id: 0,
                        description: "Milk — 2% (1 L)",
                        quantity: 1,
                        unitPrice: 5.49,
                        lineTotal: 5.49,
                        categoryId: 3,
                        variantId: 5,
                        brandId: 6,
                    },
                ],
            });
            expect((posts()[0].body as { items: unknown[] }).items).toHaveLength(2);
        },
        SLOW,
    );

    it(
        "offers only active categories and variants",
        async () => {
            renderForm();
            await screen.findByText("Save Draft");
            addItem();
            fireEvent.mouseDown(picker(1, "Category"));
            const options = await screen.findAllByRole("option");
            expect(options.map((o) => o.textContent)).toEqual(["Groceries", "Household"]);
            fireEvent.keyDown(picker(1, "Category"), { key: "Escape" });
            fireEvent.mouseDown(picker(1, "Variant"));
            expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
                "Milk — 2% (1 L)",
            ]);
        },
        SLOW,
    );

    it(
        "duplicates and removes rows, and clears them all with undo",
        async () => {
            await startExpense("20");
            addItem();
            userEvent.type(field(1, "Description"), "Eggs");
            userEvent.type(field(1, "Unit price"), "4");
            fireEvent.click(screen.getByRole("button", { name: "Duplicate item 1" }));
            expect(field(2, "Description")).toHaveValue("Eggs");
            expect(field(2, "Line total")).toHaveValue("4.00");
            expect(field(2, "Description")).toHaveFocus();
            userEvent.clear(field(2, "Description"));
            userEvent.type(field(2, "Description"), "Butter");

            fireEvent.click(screen.getByRole("button", { name: "Remove item 1" }));
            expect(screen.getAllByRole("group", { name: /^Item/ })).toHaveLength(1);
            expect(field(1, "Description")).toHaveValue("Butter");
            expect(field(1, "Description")).toHaveFocus();

            addItem();
            fireEvent.click(screen.getByRole("button", { name: "Clear items" }));
            expect(screen.queryByRole("group", { name: /^Item/ })).not.toBeInTheDocument();
            expect(screen.getByText("Removed 2 items.")).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Add item (optional)" })).toHaveFocus();
            fireEvent.click(screen.getByRole("button", { name: "Undo" }));
            expect(field(1, "Description")).toHaveValue("Butter");
            expect(screen.getAllByRole("group", { name: /^Item/ })).toHaveLength(2);
            expect(screen.queryByText("Removed 2 items.")).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "lets Tab run through a row and from the last row's Brand on to Add item",
        async () => {
            await startExpense("20");
            addItem();
            addItem();
            userEvent.click(field(2, "Description"));
            for (const name of ["Qty", "Unit price", "Line total"]) {
                userEvent.tab();
                expect(field(2, name)).toHaveFocus();
            }
            for (const name of ["Category", "Variant", "Brand"]) {
                userEvent.tab();
                expect(picker(2, name)).toHaveFocus();
            }
            userEvent.tab();
            expect(screen.getByRole("button", { name: "Add item (optional)" })).toHaveFocus();
            expect(screen.getAllByRole("group", { name: /^Item/ })).toHaveLength(2); // Tab adds no row
        },
        SLOW,
    );

    it(
        "keeps each row's identity (stable client ids) when rows above it are removed",
        async () => {
            await startExpense("20");
            for (const name of ["A", "B", "C"]) {
                addItem();
                userEvent.type(
                    screen.getAllByRole("textbox", { name: "Description" }).at(-1)!,
                    name,
                );
            }
            const inputOfC = field(3, "Description");
            fireEvent.click(screen.getByRole("button", { name: "Remove item 2" }));
            expect(
                screen
                    .getAllByRole("textbox", { name: "Description" })
                    .map((input) => (input as HTMLInputElement).value),
            ).toEqual(["A", "C"]);
            // The same input element, not a neighbour's re-filled with C's values.
            expect(field(2, "Description")).toBe(inputOfC);
        },
        SLOW,
    );

    it(
        "moves through a row with Enter and starts the next row, without submitting",
        async () => {
            await startExpense("20");
            addItem();
            userEvent.type(field(1, "Description"), "Bread{enter}");
            expect(field(1, "Qty")).toHaveFocus();
            userEvent.type(field(1, "Qty"), "{enter}");
            expect(field(1, "Unit price")).toHaveFocus();
            userEvent.type(field(1, "Unit price"), "3{enter}");
            expect(field(1, "Line total")).toHaveFocus();
            userEvent.type(field(1, "Line total"), "{enter}");
            await waitFor(() => expect(field(2, "Description")).toHaveFocus());

            // In an open picker Enter picks the option and stays put.
            await pick(1, "Category", "Gro", "Groceries");
            expect(picker(1, "Category")).toHaveValue("Groceries");
            expect(picker(1, "Category")).toHaveFocus();
            // A closed picker goes on to the next row, which already exists.
            // (skipClick: a click would open the list.)
            userEvent.type(picker(1, "Category"), "{enter}", { skipClick: true });
            expect(field(2, "Description")).toHaveFocus();

            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(posts()).toEqual([]);
        },
        SLOW,
    );

    it(
        "refuses incomplete rows: shows why, goes to the first one and sends nothing",
        async () => {
            await startExpense("20");
            addItem();
            userEvent.type(field(1, "Description"), "Apples");
            addItem();
            userEvent.type(field(2, "Unit price"), "2");
            fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

            expect(await item(1).findByText("Enter a price or line total")).toBeInTheDocument();
            expect(item(2).getByText("Describe the item or pick a variant")).toBeInTheDocument();
            await waitFor(() => expect(field(1, "Line total")).toHaveFocus());
            expect(posts()).toEqual([]);

            userEvent.type(field(1, "Line total"), "2.40");
            userEvent.type(field(2, "Description"), "Pears");
            fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
            await waitFor(() => expect(posts()).toHaveLength(1));
            expect((posts()[0].body as { items: unknown[] }).items).toHaveLength(2);
        },
        SLOW,
    );

    it(
        "checks the main fields before the rows",
        async () => {
            renderForm();
            await screen.findByText("Save Draft");
            addItem();
            userEvent.type(field(1, "Description"), "Apples");
            fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
            await waitFor(() => expect(payAccount()).toHaveFocus());
            expect(item(1).getByText("Enter a price or line total")).toBeInTheDocument();
            expect(posts()).toEqual([]);
        },
        SLOW,
    );

    it(
        "keeps the rows after a failed save",
        async () => {
            createReply = async () => json(500, { message: "Database unavailable" });
            await startExpense("20");
            addItem();
            userEvent.type(field(1, "Description"), "Rice");
            userEvent.type(field(1, "Unit price"), "7");
            fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
            expect(await screen.findByText("Database unavailable")).toBeInTheDocument();
            expect(field(1, "Description")).toHaveValue("Rice");
            expect(field(1, "Line total")).toHaveValue("7.00");
        },
        SLOW,
    );
});
