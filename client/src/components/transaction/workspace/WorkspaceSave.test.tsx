import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beginPosting, holdUntilLoaded, setUnansweredAdd } from "../../../hooks/postingActivity";
import { transactionKeys } from "../../../hooks/transactionCache";
import { TransactionWorkspace } from "./TransactionWorkspace";
import {
    AccountTypeEnum,
    CurrencyEnum,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";

// Full workspace pages: under a parallel full run, a remount or navigation can take over the
// default 1 s that findBy/waitFor allow.
configure({ asyncUtilTimeout: 5000 });

// R1-17: Save Draft and Save & Process over the workspace's real routes, against a fake server.

const accounts = [
    {
        id: 1,
        name: "Chequing",
        accountType: AccountTypeEnum.DEBIT,
        currency: CurrencyEnum.CAD,
        active: true,
    },
    {
        id: 2,
        name: "Visa",
        accountType: AccountTypeEnum.CREDIT,
        currency: CurrencyEnum.CAD,
        active: true,
    },
    {
        id: 3,
        name: "Wallet",
        accountType: AccountTypeEnum.CASH,
        currency: CurrencyEnum.CAD,
        active: true,
    },
];

const tx = (overrides: Partial<TransactionJson>): TransactionJson => ({
    id: 5,
    date: "2026-12-01T00:00:00.000Z" as unknown as Date,
    type: TransactionTypeEnum.EXPENSE,
    notes: "",
    processed: false,
    items: [],
    payAccountId: 2,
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

interface Write {
    method: string;
    path: string;
    body: TransactionJson;
    key: string | null;
}
let writes: Write[];
/** Paths of every GET, in order (R1-19: what a save makes the page fetch again). */
let gets: string[];
/** Stored transactions the page can load, by id. */
let stored: Record<number, TransactionJson>;
/** Answers a write; by default stores the transaction under the next id (or its own) and returns it. */
let reply: (write: Write) => Promise<Response> | Response;
let nextId: number;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const storeIt = (write: Write, status = 201) => {
    if (write.method === "DELETE") {
        delete stored[Number(write.path.split("/").pop())];
        return new Response(null, { status: 204 });
    }
    const id = write.body.id > 0 ? write.body.id : nextId++;
    const saved = { ...write.body, id, processed: write.path.endsWith("/process") };
    stored[id] = saved;
    return json(write.method === "PUT" ? 200 : status, saved);
};

beforeEach(() => {
    writes = [];
    gets = [];
    stored = {};
    nextId = 90;
    reply = (write) => storeIt(write);
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const method = init?.method ?? "GET";
        if (method !== "GET") {
            const write: Write = {
                method,
                path,
                body: init!.body ? JSON.parse(String(init!.body)) : null,
                key:
                    (init!.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ??
                    null,
            };
            writes.push(write);
            return reply(write);
        }
        gets.push(path);
        if (path === "/api/accounts") return json(200, accounts);
        const one = /^\/api\/transactions\/(\d+)$/.exec(path);
        if (one) {
            const found = stored[Number(one[1])];
            return found ? json(200, found) : json(404, { code: "NOT_FOUND" });
        }
        const refundable = /^\/api\/transactions\/(\d+)\/refundable$/.exec(path);
        if (refundable) {
            return json(200, {
                transactionId: 40,
                grandTotal: 19.99,
                refunded: 0,
                remaining: 19.99,
            });
        }
        return json(200, []);
    });
});
afterEach(() => jest.restoreAllMocks());

/** The current test's query client, to refetch as the app would. */
let queryClient: QueryClient;

const Location = () => {
    const { pathname, search } = useLocation();
    return <div data-testid="location">{pathname + search}</div>;
};

function renderAt(path: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient = client;
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/transactions/new" element={<TransactionWorkspace />} />
                    <Route path="/transactions/:id" element={<TransactionWorkspace />} />
                </Routes>
                <Location />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

const button = (name: string) => screen.getByRole("button", { name });
const total = () => screen.getByRole("textbox", { name: /^Total/ });
const location = () => screen.getByTestId("location");
const SLOW = 20000;

async function newExpense(totalText = "12") {
    renderAt("/transactions/new");
    const payAccount = screen.getByRole("combobox", { name: /Pay account/ });
    userEvent.type(payAccount, "Vis");
    await screen.findByRole("option", { name: "Visa" });
    userEvent.type(payAccount, "{enter}");
    userEvent.type(total(), totalText);
}

describe("while recurring payments are being added (R1-23-F1)", () => {
    it(
        "refuses Save & Process with the reason, keeps the form, and works when that ends",
        async () => {
            await newExpense("12");
            const end = beginPosting(queryClient, "adding")!;
            fireEvent.click(button("Save & Process"));
            expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
                "Recurring payments are being added as drafts.",
            );
            expect(writes).toEqual([]);
            expect(total()).toHaveValue("12");

            end();
            fireEvent.click(button("Save & Process"));
            await waitFor(() => expect(writes).toHaveLength(1));
        },
        SLOW,
    );

    it(
        "still saves a draft, which changes no balance",
        async () => {
            await newExpense("12");
            beginPosting(queryClient, "adding");
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(writes).toHaveLength(1));
        },
        SLOW,
    );
});

describe("while added drafts are unconfirmed (R1-23-F5, F7)", () => {
    it(
        "refuses Save & Process while an add is unanswered, and can settle it here",
        async () => {
            await newExpense("12");
            const request = { today: "2026-12-26", payments: [] };
            act(() => setUnansweredAdd(queryClient, { request, key: "lost-add" }));
            await screen.findByRole("alert", { name: "Add not confirmed" });
            fireEvent.click(button("Save & Process"));
            expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
                "Try that again before processing.",
            );
            expect(writes).toEqual([]);

            reply = () => json(200, []);
            fireEvent.click(button("Try again"));
            await screen.findByRole("alert", { name: "Recurring payments settled" });
            expect(screen.queryByRole("alert", { name: "Save failed" })).toBeNull();
            expect(writes).toMatchObject([
                { path: "/api/recurring-payments/due/drafts", key: "lost-add", body: request },
            ]);
            expect(total()).toHaveValue("12");
            reply = (write) => storeIt(write);
            fireEvent.click(button("Save & Process"));
            await waitFor(() => expect(writes).toHaveLength(2));
        },
        SLOW,
    );

    it(
        "refuses Save & Process until a refresh succeeds; a saved draft doesn't end it",
        async () => {
            await newExpense("12");
            queryClient.setQueryData(transactionKeys.list, []);
            act(() => holdUntilLoaded(queryClient, transactionKeys.list));
            const warning = { name: "Transactions need a refresh" };
            await screen.findByRole("alert", warning);
            fireEvent.click(button("Save & Process"));
            expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
                "Refresh the transactions before processing.",
            );
            expect(writes).toEqual([]);
            expect(total()).toHaveValue("12");

            // Puts the draft into the cached list, which is still the old one.
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            await screen.findByRole("alert", warning);
            fireEvent.click(await screen.findByRole("button", { name: "Save & Process" }));
            await screen.findByRole("alert", { name: "Save failed" });
            expect(writes.map((write) => write.path)).toEqual(["/api/transactions"]);

            fireEvent.click(button("Refresh transactions"));
            await waitFor(() => expect(screen.queryByRole("alert", warning)).toBeNull());
            expect(screen.queryByRole("alert", { name: "Save failed" })).toBeNull();
            fireEvent.click(button("Save & Process"));
            await waitFor(() => expect(writes).toHaveLength(2));
            expect(writes[1].path).toBe("/api/transactions/90/process");
        },
        SLOW,
    );
});

describe("new transactions", () => {
    it(
        "Save & Process is one POST to /process with a key, then shows the processed transaction",
        async () => {
            await newExpense("12");
            fireEvent.click(button("Save & Process"));

            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            expect(writes).toHaveLength(1);
            expect(writes[0]).toMatchObject({ method: "POST", path: "/api/transactions/process" });
            expect(writes[0].key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
            expect(writes[0].body).toMatchObject({ id: 0, grandTotal: 12, payAccountId: 2 });

            expect(await screen.findByRole("alert", { name: "Saved" })).toHaveTextContent(
                "Processed: the balances are updated and the transaction is now read-only.",
            );
            expect(screen.getByText("Processed · read-only")).toBeInTheDocument();
            expect(screen.queryByRole("form")).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "Save Draft POSTs to /api/transactions with a key, then opens the draft for editing",
        async () => {
            await newExpense("7.25");
            fireEvent.click(button("Save Draft"));

            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            expect(writes[0]).toMatchObject({ method: "POST", path: "/api/transactions" });
            expect(writes[0].key).toBeTruthy();
            expect(await screen.findByRole("alert", { name: "Saved" })).toHaveTextContent(
                "Draft saved.",
            );
            expect(await screen.findByRole("form", { name: "Quick expense" })).toBeInTheDocument();
            expect(total()).toHaveValue("7.25");
        },
        SLOW,
    );

    it(
        "treats a replayed save (200 with the stored transaction) as success",
        async () => {
            reply = (write) => storeIt(write, 200);
            await newExpense("3");
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
        },
        SLOW,
    );

    it(
        "sends one request at a time, whichever button is pressed",
        async () => {
            let release!: () => void;
            reply = (write) => new Promise((resolve) => (release = () => resolve(storeIt(write))));
            await newExpense("4");
            const form = screen.getByRole("form", { name: "Quick expense" });
            const process = button("Save & Process");
            // Two submits in one batch, before React re-renders with the saving state: only
            // the save hook's synchronous guard can stop the second.
            act(() => {
                process.click();
                form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            });
            fireEvent.click(process);
            expect(await screen.findByRole("button", { name: "Processing…" })).toBeDisabled();
            expect(button("Save Draft")).toBeDisabled();
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(writes).toHaveLength(1);
            release();
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
        },
        SLOW,
    );
});

describe("retries and failures", () => {
    it(
        "keeps the form after a network failure; a retry reuses the key, an edit or the other button gets a new one",
        async () => {
            reply = () => {
                throw new TypeError("Failed to fetch");
            };
            await newExpense("12");
            fireEvent.click(button("Save Draft"));
            expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
                "Couldn't reach the server. Nothing was lost: check the connection and save again.",
            );
            expect(total()).toHaveValue("12");
            expect(location()).toHaveTextContent("/transactions/new");

            fireEvent.click(button("Save Draft")); // the same submission again
            await waitFor(() => expect(writes).toHaveLength(2));
            expect(writes[1].key).toBe(writes[0].key);

            userEvent.type(total(), "5"); // 125: a different submission
            await waitFor(() =>
                expect(
                    screen.queryByRole("alert", { name: "Save failed" }),
                ).not.toBeInTheDocument(),
            );
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(writes).toHaveLength(3));
            expect(writes[2].key).not.toBe(writes[1].key);
            expect(writes[2].body.grandTotal).toBe(125);

            fireEvent.click(button("Save & Process")); // the other button: a new submission too
            await waitFor(() => expect(writes).toHaveLength(4));
            expect(writes[3].path).toBe("/api/transactions/process");
            expect(writes[3].key).not.toBe(writes[2].key);

            reply = (write) => storeIt(write);
            fireEvent.click(button("Save & Process"));
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            expect(writes[4].key).toBe(writes[3].key);
        },
        SLOW,
    );

    it(
        "shows a 409 next to the field it names and as a form message, keeping the draft editable",
        async () => {
            stored[5] = tx({ grandTotal: 20 });
            reply = () =>
                // The real response names no field (checked against the API); the code says it.
                json(409, {
                    code: "BACKDATED_TRANSACTION",
                    message: "Transaction date is before the latest balance of account [id=2]",
                });
            renderAt("/transactions/5");
            await screen.findByRole("form", { name: "Quick expense" });
            fireEvent.click(button("Save & Process"));

            expect(await screen.findByRole("alert", { name: "Save failed" })).toHaveTextContent(
                "Transaction date is before the latest balance",
            );
            const date = screen.getByLabelText(/^Date/);
            expect(date).toHaveAccessibleDescription(
                "Transaction date is before the latest balance of account [id=2]",
            );
            await waitFor(() => expect(date).toHaveFocus());
            expect(writes[0]).toMatchObject({ method: "PUT", path: "/api/transactions/5/process" });
            expect(screen.getByText("Draft")).toBeInTheDocument();
            expect(total()).toHaveValue("20.00");
        },
        SLOW,
    );

    it(
        "puts an item error on the row that was sent at that position, skipping blank rows",
        async () => {
            reply = () =>
                json(400, {
                    code: "VALIDATION_ERROR",
                    field: "items[1].lineTotal",
                    message: "Line total is too large",
                });
            await newExpense("50");
            const addItem = () => fireEvent.click(button("Add item (optional)"));
            const row = (n: number) => within(screen.getByRole("group", { name: `Item ${n}` }));
            addItem();
            userEvent.type(row(1).getByRole("textbox", { name: "Description" }), "Apples");
            userEvent.type(row(1).getByRole("textbox", { name: "Unit price" }), "2");
            addItem(); // left blank: not sent
            addItem();
            userEvent.type(row(3).getByRole("textbox", { name: "Description" }), "Pears");
            userEvent.type(row(3).getByRole("textbox", { name: "Unit price" }), "3");
            fireEvent.click(button("Save Draft"));

            expect(await row(3).findByText("Line total is too large")).toBeInTheDocument();
            expect(row(1).queryByText("Line total is too large")).not.toBeInTheDocument();
            await waitFor(() =>
                expect(row(3).getByRole("textbox", { name: "Line total" })).toHaveFocus(),
            );
            expect(writes[0].body.items).toHaveLength(2);
        },
        SLOW,
    );

    it(
        "focuses the Store picker when the server names the store, opening the details",
        async () => {
            reply = () =>
                json(400, {
                    code: "VALIDATION_ERROR",
                    field: "storeId",
                    message: "Store with [id=7] does not exist",
                });
            await newExpense("6");
            fireEvent.click(button("Save Draft"));
            const store = await screen.findByRole("combobox", { name: "Store" });
            await waitFor(() => expect(store).toHaveFocus());
            expect(store).toHaveAccessibleDescription("Store with [id=7] does not exist");
        },
        SLOW,
    );

    it(
        "gets a fresh key after the server says the key was used for a different request",
        async () => {
            reply = () =>
                json(409, {
                    code: "IDEMPOTENCY_KEY_REUSED",
                    field: "Idempotency-Key",
                    message: "Idempotency-Key [x] was already used for a different request",
                });
            await newExpense("9");
            fireEvent.click(button("Save Draft"));
            expect(await screen.findByRole("alert", { name: "Save failed" })).toBeInTheDocument();
            reply = (write) => storeIt(write);
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            expect(writes[1].key).not.toBe(writes[0].key);
        },
        SLOW,
    );
});

describe("editing drafts in the workspace", () => {
    it(
        "saves an expense draft with PUT /:id, and processes it with PUT /:id/process",
        async () => {
            stored[5] = tx({ grandTotal: 20, notes: "groceries" });
            renderAt("/transactions/5");
            await screen.findByRole("form", { name: "Quick expense" });
            await waitFor(() =>
                expect(screen.getByRole("combobox", { name: /Pay account/ })).toHaveValue("Visa"),
            );
            userEvent.clear(total());
            userEvent.type(total(), "22");
            fireEvent.click(button("Save Draft"));

            expect(await screen.findByRole("alert", { name: "Saved" })).toHaveTextContent(
                "Draft saved.",
            );
            expect(writes[0]).toMatchObject({ method: "PUT", path: "/api/transactions/5" });
            expect(writes[0].body).toMatchObject({ id: 5, grandTotal: 22, notes: "groceries" });

            fireEvent.click(button("Save & Process"));
            expect(await screen.findByText("Processed · read-only")).toBeInTheDocument();
            expect(writes[1]).toMatchObject({ method: "PUT", path: "/api/transactions/5/process" });
            expect(writes[1].key).not.toBe(writes[0].key);
        },
        SLOW,
    );

    it(
        "opens an income draft in its form and processes it",
        async () => {
            stored[6] = tx({
                id: 6,
                type: TransactionTypeEnum.INCOME,
                payAccountId: null,
                counterpartyAccountId: 1,
                subtotal: 0,
                grandTotal: 0,
                amount: 1500,
            });
            renderAt("/transactions/6");
            const form = await screen.findByRole("form", { name: "Income" });
            await waitFor(() =>
                expect(within(form).getByRole("combobox", { name: /Deposit to/ })).toHaveValue(
                    "Chequing",
                ),
            );
            expect(within(form).getByRole("textbox", { name: /^Amount/ })).toHaveValue("1500.00");
            fireEvent.click(button("Save & Process"));
            expect(await screen.findByText("Processed · read-only")).toBeInTheDocument();
            expect(writes[0]).toMatchObject({ method: "PUT", path: "/api/transactions/6/process" });
            expect(writes[0].body).toMatchObject({
                id: 6,
                type: "Income",
                counterpartyAccountId: 1,
                amount: 1500,
            });
        },
        SLOW,
    );

    it(
        "starts the form over when the draft changes underneath it, so a change made elsewhere isn't saved back stale",
        async () => {
            stored[6] = tx({
                id: 6,
                type: TransactionTypeEnum.INCOME,
                payAccountId: null,
                counterpartyAccountId: 1,
                subtotal: 0,
                grandTotal: 0,
                amount: 1500,
            });
            renderAt("/transactions/6");
            const amount = async () =>
                within(await screen.findByRole("form", { name: "Income" })).getByRole("textbox", {
                    name: /^Amount/,
                });
            expect(await amount()).toHaveValue("1500.00");

            // The draft is changed elsewhere (another tab), and this page refetches it.
            stored[6] = { ...stored[6], amount: 1750 };
            await act(() => queryClient.invalidateQueries({ queryKey: ["transactions", 6] }));

            // The workspace shows the stored amount, and saves that, not the old one.
            // One query per try: the form is replaced (remounted) while this waits.
            await waitFor(() =>
                expect(screen.getByRole("textbox", { name: /^Amount/ })).toHaveValue("1750.00"),
            );
            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(writes.filter((w) => w.key !== null)).toHaveLength(1));
            expect(writes.find((w) => w.key !== null)!.body.amount).toBe(1750);
        },
        SLOW,
    );

    it(
        "keeps what was typed when the draft is refetched unchanged",
        async () => {
            stored[6] = tx({
                id: 6,
                type: TransactionTypeEnum.INCOME,
                payAccountId: null,
                counterpartyAccountId: 1,
                subtotal: 0,
                grandTotal: 0,
                amount: 1500,
            });
            renderAt("/transactions/6");
            const form = await screen.findByRole("form", { name: "Income" });
            const amount = within(form).getByRole("textbox", { name: /^Amount/ });
            userEvent.clear(amount);
            userEvent.type(amount, "1600");
            const loads = () =>
                (global.fetch as jest.Mock).mock.calls.filter((c) =>
                    String(c[0]).endsWith("/api/transactions/6"),
                ).length;
            const before = loads();
            // Any save elsewhere refetches transactions; this draft's stored data is the same.
            act(() => {
                queryClient.invalidateQueries({ queryKey: ["transactions"] });
            });
            await waitFor(() => expect(loads()).toBeGreaterThan(before));
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(
                within(screen.getByRole("form", { name: "Income" })).getByRole("textbox", {
                    name: /^Amount/,
                }),
            ).toHaveValue("1600");
        },
        SLOW,
    );

    it(
        "opens a refund draft in the refund form, with its original",
        async () => {
            stored[40] = tx({ id: 40, processed: true, grandTotal: 19.99, subtotal: 19.99 });
            stored[41] = tx({
                id: 41,
                type: TransactionTypeEnum.REFUND,
                payAccountId: null,
                counterpartyAccountId: 2,
                refundOfId: 40,
                subtotal: 4.5,
                taxTotal: 0.5,
                grandTotal: 5,
            });
            renderAt("/transactions/41");
            expect(await screen.findByText("Refunding expense #40")).toBeInTheDocument();
            const refundTotal = screen.getByRole("textbox", { name: /^Refund total/ });
            expect(refundTotal).toHaveValue("5.00");
            expect(screen.getByRole("textbox", { name: /^Tax/ })).toHaveValue("0.50");
            fireEvent.click(button("Save Draft"));
            await screen.findByRole("alert", { name: "Saved" });
            expect(writes[0]).toMatchObject({ method: "PUT", path: "/api/transactions/41" });
            expect(writes[0].body).toMatchObject({
                id: 41,
                refundOfId: 40,
                grandTotal: 5,
                taxTotal: 0.5,
            });
        },
        SLOW,
    );
});

describe("disabled buttons say why", () => {
    it("disables both buttons with the reason when accounts can't load", async () => {
        jest.restoreAllMocks();
        jest.spyOn(global, "fetch").mockImplementation(async (input) =>
            String(input).endsWith("/api/accounts")
                ? json(500, { message: "Database unavailable" })
                : json(200, []),
        );
        renderAt("/transactions/new?type=Transfer");
        await waitFor(() => expect(button("Save & Process")).toBeDisabled());
        expect(button("Save Draft")).toBeDisabled();
        expect(button("Save & Process")).toHaveAccessibleDescription(
            "Accounts couldn't load, so it can't be saved yet. Retry above.",
        );
    });
});

describe("caching (R1-19)", () => {
    it(
        "a save is one request: the list and the saved transaction come from its answer",
        async () => {
            await newExpense("7.25");
            // The list (for recent accounts) and the reference lists are loaded.
            await waitFor(() => expect(gets).toContain("/api/transactions"));
            gets = [];

            fireEvent.click(button("Save Draft"));
            await waitFor(() => expect(location()).toHaveTextContent("/transactions/90"));
            expect(await screen.findByRole("form", { name: "Quick expense" })).toBeInTheDocument();
            expect(total()).toHaveValue("7.25");

            expect(writes).toHaveLength(1);
            // Not the list again, not the draft just saved, not the reference lists.
            expect(gets).toEqual([]);
            // The list now holds the draft, from the save's answer.
            const list = queryClient.getQueryData<TransactionJson[]>(["transactions"]);
            expect(list?.map((t) => t.id)).toContain(90);
        },
        SLOW,
    );

    it(
        "fetches each reference list once for the whole workspace, and keeps it fresh",
        async () => {
            stored[5] = tx({ id: 5 });
            renderAt("/transactions/5");
            expect(await screen.findByRole("form", { name: "Quick expense" })).toBeInTheDocument();
            await waitFor(() => expect(gets).toContain("/api/brands"));

            // The page (summary, refund link) and the form inside it share one subscription each.
            for (const key of [
                "accounts",
                "stores",
                "persons",
                "categories",
                "products",
                "brands",
            ]) {
                const query = queryClient.getQueryCache().find({ queryKey: [key] })!;
                expect([key, query.getObserversCount()]).toEqual([key, 1]);
                // Fresh for minutes, so moving between pages doesn't refetch it.
                expect([key, query.isStale()]).toEqual([key, false]);
                expect([key, gets.filter((path) => path === `/api/${key}`)]).toEqual([
                    key,
                    [`/api/${key}`],
                ]);
            }
            const draft = queryClient.getQueryCache().find({ queryKey: ["transactions", 5] })!;
            expect(draft.isStale()).toBe(false);
        },
        SLOW,
    );
});

describe("deleting a draft (R1-20)", () => {
    it(
        "deletes a draft from its page after asking, and goes back to the list",
        async () => {
            stored[5] = tx({ id: 5 });
            renderAt("/transactions/5");
            await screen.findByRole("form", { name: "Quick expense" });

            fireEvent.click(button("Delete draft"));
            const dialog = await screen.findByRole("dialog", { name: "Delete draft #5?" });
            expect(dialog).toHaveTextContent("A draft changes no balance");
            fireEvent.click(within(dialog).getByRole("button", { name: "Delete draft" }));

            await waitFor(() => expect(writes.map((w) => w.method)).toContain("DELETE"));
            await waitFor(() => expect(location()).toHaveTextContent(/^\/transactions$/));
            expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
                "DELETE /api/transactions/5",
            ]);
            // The cache knows it's gone: opening it again says "not found" without asking.
            expect(queryClient.getQueryData(["transactions", 5])).toBeNull();
        },
        SLOW,
    );

    it(
        "stays on the draft and says why when the delete fails",
        async () => {
            stored[5] = tx({ id: 5 });
            reply = () =>
                json(409, {
                    code: "TRANSACTION_PROCESSED",
                    message: "Transaction is processed. Cannot be deleted.",
                });
            renderAt("/transactions/5");
            await screen.findByRole("form", { name: "Quick expense" });

            fireEvent.click(button("Delete draft"));
            const dialog = await screen.findByRole("dialog", { name: "Delete draft #5?" });
            fireEvent.click(within(dialog).getByRole("button", { name: "Delete draft" }));

            expect(
                await within(dialog).findByRole("alert", { name: "Delete failed" }),
            ).toHaveTextContent("Transaction is processed. Cannot be deleted.");
            expect(location()).toHaveTextContent("/transactions/5");
            expect(stored[5]).toBeDefined();
        },
        SLOW,
    );
});
