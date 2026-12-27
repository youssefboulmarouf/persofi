import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { Dashboard } from "../dashborad/Dashboard";
import { Transactions } from "../transaction/Transactions";
import { RecurringPayments } from "./RecurringPayments";
import { todayLocal } from "../transaction/workspace/quickExpense";
import { DuePayments } from "./DuePayments";
import { useUpdateAccount } from "../../hooks/useAccounts";
import { usePostingActivity } from "../../hooks/postingActivity";
import { DuePaymentJson, RecurringPaymentJson } from "../../model/PersofiModels";

// R1-23: the Due panel on the dashboard and the transactions page, and the management page,
// against a small in-memory server. The due rules themselves are tested on the backend.

jest.mock("react-apexcharts", () => ({ __esModule: true, default: () => null }));

const SLOW = 20000;
let accounts: any[];
const initialAccounts = [
    { id: 1, name: "Checking", accountType: "Debit", currency: "CAD", active: true },
    { id: 2, name: "Old card", accountType: "Credit", currency: "CAD", active: false },
];
const dueOf = (id: number, name: string, month: string, overrides = {}): DuePaymentJson => ({
    recurringPaymentId: id,
    month,
    date: `${month}-05`,
    name,
    amount: 30,
    payAccountId: 1,
    accountName: "Checking",
    accountActive: true,
    revision: `rev-${id}`,
    ...overrides,
});
const paymentOf = (id: number, name: string, overrides = {}): RecurringPaymentJson => ({
    id,
    name,
    amount: 30,
    dayOfMonth: 5,
    startMonth: "2026-01",
    active: true,
    payAccountId: 1,
    storeId: null,
    personId: null,
    categoryId: null,
    notes: null,
    skippedMonths: [],
    ...overrides,
});

let due: DuePaymentJson[];
let payments: RecurringPaymentJson[];
let transactions: any[];
/** Writes, as [method, path, body]. */
let writes: [string, string, any][];
/** Answers a write instead of the default; may throw like a lost connection. */
let onWrite: (() => Response | Promise<Response>) | null;
let gate: Promise<void> | null;
/** Holds the next answers to GET /transactions. */
let listGate: Promise<void> | null;
/** Every GET, by path. */
let reads: string[];
let dueFails: boolean;
/** Idempotency keys of the adds, in order, and what the server answered to each key. */
let addKeys: string[];
let stored: Map<string, any[]>;
/** GET /transactions gets no answer. */
let listFails: boolean;
/** The current test's query client. */
let client: QueryClient;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const isMonth = (d: DuePaymentJson, id: number, month: string) =>
    d.recurringPaymentId === id && d.month === month;

/** What the server stores for an add. */
function commitDrafts(chosen: { recurringPaymentId: number; month: string; amount: number }[]) {
    const created = chosen.map((c) => {
        const d = due.find((entry) => isMonth(entry, c.recurringPaymentId, c.month))!;
        return {
            id: 100 + transactions.length + chosen.indexOf(c),
            date: `${d.date}T00:00:00.000Z`,
            type: "Expense",
            notes: d.name,
            processed: false,
            items: [],
            payAccountId: 1,
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: c.amount,
            taxTotal: 0,
            grandTotal: c.amount,
            amount: 0,
        };
    });
    transactions = [...transactions, ...created];
    due = due.filter((d) => !chosen.some((c) => isMonth(d, c.recurringPaymentId, c.month)));
    return created;
}

/** Serves the latest add as the server does: a key it has stored gets the same drafts again. */
function serveAdd(key = addKeys[addKeys.length - 1], request = writes[writes.length - 1][2]) {
    const again = stored.get(key);
    if (again) return json(again, 200);
    const drafts = commitDrafts(request.payments);
    stored.set(key, drafts);
    return json(drafts, 201);
}

beforeEach(() => {
    due = [dueOf(1, "Gym", "2026-01"), dueOf(2, "Netflix", "2026-01", { amount: 16.5 })];
    payments = [];
    transactions = [];
    writes = [];
    onWrite = null;
    gate = null;
    listGate = null;
    reads = [];
    accounts = initialAccounts;
    dueFails = false;
    listFails = false;
    addKeys = [];
    stored = new Map();
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/");
        const method = init?.method ?? "GET";
        if (method === "GET") {
            reads.push(path);
            if (path === "/transactions" && listGate) await listGate;
            if (path === "/transactions" && listFails) throw new TypeError("Failed to fetch");
            if (path.startsWith("/recurring-payments/due")) {
                return dueFails ? json({ message: "Database is down" }, 500) : json(due);
            }
            if (path === "/recurring-payments") return json(payments);
            if (path === "/transactions") return json(transactions);
            return json(path === "/accounts" ? accounts : []);
        }
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        writes.push([method, path, body]);
        const isAdd = path === "/recurring-payments/due/drafts";
        const key = (init?.headers as Record<string, string>)?.["Idempotency-Key"];
        if (isAdd) addKeys.push(key);
        if (gate) await gate;
        if (onWrite) return onWrite();
        if (isAdd) return serveAdd(key, body);
        const processing = /^\/transactions\/(\d+)\/process$/.exec(path);
        if (processing) {
            const stored = transactions.find((t) => t.id === Number(processing[1]));
            stored.processed = true;
            return json({ ...stored });
        }
        if (method === "PUT" && path.startsWith("/accounts/")) {
            // The server's due list carries the account's name and status.
            accounts = accounts.map((a) => (a.id === body.id ? body : a));
            due = due.map((d) =>
                d.payAccountId === body.id
                    ? { ...d, accountName: body.name, accountActive: body.active }
                    : d,
            );
            return json(body);
        }
        const skip = /^\/recurring-payments\/(\d+)\/skips\/(.+)$/.exec(path);
        if (skip && method === "PUT") {
            due = due.filter((d) => !isMonth(d, Number(skip[1]), skip[2]));
        }
        if (skip && method === "DELETE") {
            due = [dueOf(Number(skip[1]), "Gym", skip[2]), ...due];
            payments = payments.map((p) => ({ ...p, skippedMonths: [] }));
        }
        if (skip || method === "DELETE") return new Response(null, { status: 204 });
        return json(paymentOf(9, "Saved"));
    });
});
afterEach(() => jest.restoreAllMocks());

/** Stands in for the Accounts page: saves one account the way its dialog does. */
const AccountEditor = () => {
    const { mutate } = useUpdateAccount();
    const save = (change: object) => () => mutate({ ...accounts[0], ...change });
    return (
        <>
            <button onClick={save({ active: false })}>Deactivate</button>
            <button onClick={save({ active: true })}>Reactivate</button>
            <button onClick={save({ name: "Everyday" })}>Rename</button>
        </>
    );
};
const Activity = () => <output aria-label="Activity">{usePostingActivity() ?? "none"}</output>;

/** A promise the test settles itself, so requests overlap for certain. */
function held() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    return { promise, release };
}

function open(path: string) {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (path === "/") {
        // The dashboard's charts make new empty lists on every render until their data arrives,
        // which never settles under act(). Its own data is loaded beforehand; what is due isn't.
        const lists = ["transactions", "balances", "stores", "persons", "categories", "products"];
        lists.forEach((key) => client.setQueryData([key], []));
        client.setQueryData(["accounts"], accounts);
    }
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/transactions" element={<Transactions />} />
                    <Route path="/recurring-payments" element={<RecurringPayments />} />
                    <Route path="/panel" element={<DuePayments linkToTransactions />} />
                </Routes>
                <Link to="/">to dashboard</Link>
                <Link to="/panel">to panel</Link>
                <Link to="/transactions">to transactions</Link>
                <AccountEditor />
                <Activity />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}
const panel = () => screen.findByRole("region", { name: "Due payments" });
const amount = (label: string) => screen.getByRole("textbox", { name: `Amount of ${label}` });
const addButton = () => screen.getByRole("button", { name: /^Add as drafts/ });

describe("the Due panel", () => {
    it(
        "adds the chosen payments with changed amounts, ready to process on the same page",
        async () => {
            open("/transactions");
            await panel();
            fireEvent.change(amount("Netflix 2026-01"), { target: { value: "18,99" } });
            userEvent.click(addButton());

            expect(await screen.findByRole("alert", { name: "Drafts added" })).toHaveTextContent(
                "2 drafts added.",
            );
            expect(writes).toEqual([
                [
                    "POST",
                    "/recurring-payments/due/drafts",
                    {
                        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
                        payments: [
                            {
                                recurringPaymentId: 1,
                                month: "2026-01",
                                amount: 30,
                                revision: "rev-1",
                            },
                            {
                                recurringPaymentId: 2,
                                month: "2026-01",
                                amount: 18.99,
                                revision: "rev-2",
                            },
                        ],
                    },
                ],
            ]);
            expect(
                await screen.findByRole("button", { name: "Process all drafts (2)" }),
            ).toBeInTheDocument();
            await waitFor(() =>
                expect(screen.queryByRole("button", { name: /^Add as/ })).not.toBeInTheDocument(),
            );
        },
        SLOW,
    );

    it(
        "shows the same payments on the dashboard, and what is done there shows on the transactions page",
        async () => {
            open("/");
            const region = await panel();
            expect(within(region).getByText("Due payments (2)")).toBeInTheDocument();
            userEvent.click(screen.getByRole("button", { name: "Skip Gym 2026-01" }));
            expect(await screen.findByRole("alert", { name: "Month skipped" })).toHaveTextContent(
                "Gym skipped for 2026-01.",
            );
            await screen.findByText("Due payments (1)");
            userEvent.click(addButton());
            await screen.findByRole("alert", { name: "Drafts added" });

            userEvent.click(screen.getByRole("link", { name: "Go to transactions" }));
            expect(
                await screen.findByRole("button", { name: "Process all drafts (1)" }),
            ).toBeInTheDocument();
            // Nothing left to say there: the panel is hidden.
            expect(screen.queryByRole("region", { name: "Due payments" })).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "undoes a skip",
        async () => {
            open("/transactions");
            await panel();
            userEvent.click(screen.getByRole("button", { name: "Skip Gym 2026-01" }));
            userEvent.click(await screen.findByRole("button", { name: "Undo" }));
            await screen.findByText("Due payments (2)");
            expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual([
                "PUT /recurring-payments/1/skips/2026-01",
                "DELETE /recurring-payments/1/skips/2026-01",
            ]);
        },
        SLOW,
    );

    it(
        "leaves out deselected payments, and stops at an invalid amount with the reason",
        async () => {
            open("/transactions");
            await panel();
            fireEvent.change(amount("Netflix 2026-01"), { target: { value: "0" } });
            expect(addButton()).toBeDisabled();
            expect(screen.getByText("Must be more than 0")).toBeInTheDocument();
            expect(screen.getByText("Correct the highlighted amounts first.")).toBeInTheDocument();

            userEvent.click(screen.getByRole("checkbox", { name: "Add Netflix 2026-01" }));
            expect(addButton()).toHaveTextContent("Add as drafts (1)");
            userEvent.click(addButton());
            await screen.findByRole("alert", { name: "Drafts added" });
            expect(writes[0][2].payments).toEqual([
                { recurringPaymentId: 1, month: "2026-01", amount: 30, revision: "rev-1" },
            ]);
        },
        SLOW,
    );

    it(
        "can't add a payment whose account is inactive, and says why",
        async () => {
            due = [dueOf(3, "Paper", "2026-01", { accountName: "Old card", accountActive: false })];
            open("/transactions");
            await panel();
            expect(screen.getByRole("checkbox", { name: "Add Paper 2026-01" })).toBeDisabled();
            expect(screen.getByText(/this account is inactive/)).toBeInTheDocument();
            expect(addButton()).toBeDisabled();
            expect(screen.getByText("Select at least one payment.")).toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "keeps typed amounts after a refusal and reloads what is due",
        async () => {
            open("/transactions");
            await panel();
            fireEvent.change(amount("Netflix 2026-01"), { target: { value: "20" } });
            onWrite = () => {
                due = due.filter((d) => d.name !== "Gym"); // Added in another tab.
                return json(
                    { code: "RECURRING_MONTH_RECORDED", message: "Gym was already added." },
                    409,
                );
            };
            userEvent.click(addButton());
            expect(
                await screen.findByRole("alert", { name: "Due payments failed" }),
            ).toHaveTextContent("Gym was already added.");
            await screen.findByText("Due payments (1)");
            expect(amount("Netflix 2026-01")).toHaveValue("20");
        },
        SLOW,
    );

    it(
        "asks again with the same key when the answer was lost, and shows the drafts once",
        async () => {
            open("/transactions");
            await panel();
            onWrite = () => {
                onWrite = null;
                serveAdd();
                throw new TypeError("Failed to fetch");
            };
            userEvent.click(addButton());
            expect(await screen.findByRole("alert", { name: "Drafts added" })).toHaveTextContent(
                "2 drafts added.",
            );
            expect(
                await screen.findByRole("button", { name: "Process all drafts (2)" }),
            ).toBeEnabled();
            expect(addKeys).toHaveLength(2);
            expect(addKeys[0]).toBeTruthy();
            expect(addKeys[1]).toBe(addKeys[0]);
            expect(writes[1]).toEqual(writes[0]);
            expect(transactions).toHaveLength(2);
        },
        SLOW,
    );

    it(
        "sends one request on a double click",
        async () => {
            let release!: () => void;
            gate = new Promise((resolve) => (release = resolve));
            open("/transactions");
            await panel();
            const button = addButton();
            act(() => {
                button.click();
                button.click();
            });
            await waitFor(() => expect(writes).toHaveLength(1));
            release();
            await screen.findByRole("alert", { name: "Drafts added" });
            expect(writes).toHaveLength(1);
        },
        SLOW,
    );

    it(
        "makes a month due again when its draft is deleted from the list",
        async () => {
            const today = new Date().toISOString();
            transactions = [
                {
                    id: 50,
                    date: today,
                    type: "Expense",
                    notes: "Gym",
                    processed: false,
                    items: [],
                    payAccountId: 1,
                    counterpartyAccountId: null,
                    grandTotal: 30,
                    amount: 0,
                },
            ];
            due = [];
            open("/transactions");
            userEvent.click(await screen.findByRole("button", { name: "delete" }));
            due = [dueOf(1, "Gym", "2026-01")];
            expect(screen.queryByRole("region", { name: "Due payments" })).not.toBeInTheDocument();
            userEvent.click(await screen.findByRole("button", { name: "Delete draft" }));
            expect(await screen.findByText("Due payments (1)")).toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "says when what is due can't be loaded, and retries",
        async () => {
            dueFails = true;
            open("/transactions");
            const alert = await screen.findByRole("alert", {
                name: "Due payments failed to load",
            });
            expect(alert).toHaveTextContent("Database is down");
            dueFails = false;
            userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
            await screen.findByText("Due payments (2)");
        },
        SLOW,
    );
});

describe("the Recurring payments page", () => {
    const type = (label: RegExp, value: string) =>
        fireEvent.change(screen.getByLabelText(label), { target: { value } });

    it(
        "adds a payment, after showing what is missing",
        async () => {
            open("/recurring-payments");
            await screen.findByText("No recurring payments yet.");
            userEvent.click(screen.getByRole("button", { name: "Add payment" }));
            const dialog = await screen.findByRole("dialog", { name: "Add recurring payment" });
            const save = within(dialog).getByRole("button", { name: "Save" });
            userEvent.click(save);
            expect(within(dialog).getByText("Enter a name")).toBeInTheDocument();
            expect(within(dialog).getByText("Enter a day from 1 to 31")).toBeInTheDocument();
            expect(writes).toEqual([]);

            type(/^Name/, " Gym ");
            type(/^Usual amount/, "30.50");
            type(/^Day of the month/, "31");
            type(/^First month/, "2026-12");
            userEvent.click(within(dialog).getByRole("combobox", { name: /^Pay account/ }));
            // Only active accounts are offered.
            expect(screen.queryByRole("option", { name: /Old card/ })).not.toBeInTheDocument();
            userEvent.click(await screen.findByRole("option", { name: "Checking" }));
            userEvent.click(save);

            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            expect(writes).toEqual([
                [
                    "POST",
                    "/recurring-payments",
                    {
                        name: "Gym",
                        amount: 30.5,
                        dayOfMonth: 31,
                        startMonth: "2026-12",
                        payAccountId: 1,
                        storeId: null,
                        personId: null,
                        categoryId: null,
                        notes: null,
                    },
                ],
            ]);
        },
        SLOW,
    );

    it(
        "keeps the form when saving fails, with the message on the field the server names",
        async () => {
            payments = [paymentOf(4, "Paper", { payAccountId: 2 })];
            onWrite = () =>
                json({ message: "The pay account doesn't exist", field: "payAccountId" }, 400);
            open("/recurring-payments");
            userEvent.click(await screen.findByRole("button", { name: "Edit Paper" }));
            const dialog = await screen.findByRole("dialog", { name: "Edit Paper" });
            // The inactive account it already uses is still shown.
            const account = within(dialog).getByRole("combobox", { name: /^Pay account/ });
            await waitFor(() => expect(account).toHaveValue("Old card (inactive)"));
            type(/^Usual amount/, "45");
            userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

            await within(dialog).findByRole("alert", { name: "Save failed" });
            expect(account).toHaveAccessibleDescription("The pay account doesn't exist");
            expect(within(dialog).getByLabelText(/^Usual amount/)).toHaveValue("45");
            expect(writes[0].slice(0, 2)).toEqual(["PUT", "/recurring-payments/4"]);
        },
        SLOW,
    );

    it(
        "pauses, resumes, undoes a skip and deletes after asking",
        async () => {
            payments = [
                paymentOf(1, "Gym", { skippedMonths: ["2026-02"] }),
                paymentOf(2, "Pool", { active: false }),
            ];
            open("/recurring-payments");
            const done = () => screen.findByRole("alert", { name: "Done" });
            const ready = (name: string) =>
                waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());

            userEvent.click(await screen.findByRole("button", { name: "Pause Gym" }));
            expect(await done()).toHaveTextContent("won't come due");
            await ready("Resume Pool");
            userEvent.click(screen.getByRole("button", { name: "Resume Pool" }));
            await waitFor(async () =>
                expect(await done()).toHaveTextContent("Pool resumed from this month."),
            );
            await ready("Undo skip of Gym 2026-02");
            userEvent.click(screen.getByRole("button", { name: "Undo skip of Gym 2026-02" }));
            await waitFor(async () =>
                expect(await done()).toHaveTextContent("no longer skipped for 2026-02"),
            );
            await ready("Delete Pool");
            userEvent.click(screen.getByRole("button", { name: "Delete Pool" }));
            expect(writes).toHaveLength(3);
            userEvent.click(await screen.findByRole("button", { name: "Delete payment" }));
            await waitFor(async () => expect(await done()).toHaveTextContent("Pool deleted."));
            expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual([
                "POST /recurring-payments/1/pause",
                "POST /recurring-payments/2/resume",
                "DELETE /recurring-payments/1/skips/2026-02",
                "DELETE /recurring-payments/2",
            ]);
        },
        SLOW,
    );
});

/** A draft dated today, so the list's default dates show it. */
const groceries = () => ({
    id: 50,
    date: `${todayLocal()}T00:00:00.000Z`,
    type: "Expense",
    notes: "Groceries",
    processed: false,
    items: [],
    payAccountId: 1,
    counterpartyAccountId: null,
    storeId: null,
    personId: null,
    refundOfId: null,
    subtotal: 100,
    taxTotal: 0,
    grandTotal: 100,
    amount: 0,
});
const activity = () => screen.getByLabelText("Activity");
const batchButton = () => screen.findByRole("button", { name: /^Process all drafts/ });
const rowButton = () => screen.findByRole("button", { name: "process" });
const paths = () => writes.map(([, path]) => path);
const go = (name: string) => userEvent.click(screen.getByRole("link", { name }));

describe("adding and processing never overlap (R1-23-F1)", () => {
    it(
        "holds off batch and single processing until the new drafts are listed, then runs in date order",
        async () => {
            transactions = [groceries()];
            const creation = held();
            gate = creation.promise;
            open("/transactions");
            await panel();
            expect(await batchButton()).toBeEnabled();
            userEvent.click(addButton());

            expect(
                await screen.findByRole("alert", { name: "Adding recurring payments" }),
            ).toHaveTextContent("Process transactions when that finishes.");
            expect(await batchButton()).toBeDisabled();
            expect(await rowButton()).toBeDisabled();
            fireEvent.click(await batchButton());
            fireEvent.click(await rowButton());
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
            expect(paths()).toEqual(["/recurring-payments/due/drafts"]);

            gate = null;
            creation.release();
            const all = await screen.findByRole("button", { name: "Process all drafts (3)" });
            await waitFor(() => expect(all).toBeEnabled());
            userEvent.click(all);
            userEvent.click(await screen.findByRole("button", { name: "Process all" }));
            await screen.findByRole("alert", { name: "Drafts processed" });
            // Both memberships (January) before the groceries (today).
            const [gym, netflix] = transactions.filter((t) => t.id !== 50).map((t) => t.id);
            expect(paths().slice(1)).toEqual([
                `/transactions/${gym}/process`,
                `/transactions/${netflix}/process`,
                "/transactions/50/process",
            ]);
        },
        SLOW,
    );

    it(
        "refuses a click on Process in the same tick as the add",
        async () => {
            transactions = [groceries()];
            const creation = held();
            gate = creation.promise;
            open("/transactions");
            await panel();
            const [add, row] = [addButton(), await rowButton()];
            act(() => {
                add.click();
                row.click();
            });
            expect(await screen.findByRole("alert", { name: "Process failed" })).toHaveTextContent(
                "Recurring payments are being added as drafts.",
            );
            expect(paths()).toEqual(["/recurring-payments/due/drafts"]);
            creation.release();
            await waitFor(() => expect(activity()).toHaveTextContent("none"));
        },
        SLOW,
    );

    it(
        "refuses a click on Add in the same tick as a process, and keeps the typed amounts",
        async () => {
            transactions = [groceries()];
            open("/transactions");
            await panel();
            fireEvent.change(amount("Gym 2026-01"), { target: { value: "31" } });
            const [add, row] = [addButton(), await rowButton()];
            act(() => {
                row.click();
                add.click();
            });
            expect(
                await screen.findByRole("alert", { name: "Due payments failed" }),
            ).toHaveTextContent("Transactions are being processed.");
            await waitFor(() => expect(addButton()).toBeEnabled());
            expect(paths()).toEqual(["/transactions/50/process"]);
            expect(amount("Gym 2026-01")).toHaveValue("31");
        },
        SLOW,
    );

    // The dashboard's list was preloaded empty, so there it holds only the two new drafts.
    it.each([
        ["/", 0, 2],
        ["/panel", 1, 3],
    ])(
        "keeps holding after moving from %s to the transactions page",
        async (start, listed, afterwards) => {
            transactions = [groceries()];
            const creation = held();
            gate = creation.promise;
            open(start);
            await panel();
            userEvent.click(addButton());
            await waitFor(() => expect(writes).toHaveLength(1));

            go("to transactions");
            expect(
                await screen.findByRole("alert", { name: "Adding recurring payments" }),
            ).toBeInTheDocument();
            // The panel there can't add a second time either.
            expect(await screen.findByRole("button", { name: "Adding…" })).toBeDisabled();
            const process = screen.queryAllByRole("button", { name: /^(process|Process all .*)$/ });
            expect(process.filter((control) => !control.hasAttribute("disabled"))).toEqual([]);
            expect(screen.queryAllByRole("button", { name: "process" })).toHaveLength(listed);

            gate = null;
            creation.release();
            const all = await screen.findByRole("button", {
                name: `Process all drafts (${afterwards})`,
            });
            await waitFor(() => expect(all).toBeEnabled());
            expect(paths()).toEqual(["/recurring-payments/due/drafts"]);
        },
        SLOW,
    );

    it(
        "waits for a list that was never loaded before letting processing start",
        async () => {
            const loading = held();
            listGate = loading.promise;
            open("/panel");
            await panel();
            userEvent.click(addButton());
            // The drafts are stored and the list is being fetched, but it isn't here yet.
            await waitFor(() => expect(reads).toContain("/transactions"));
            expect(transactions).toHaveLength(2);
            expect(activity()).toHaveTextContent("adding");
            loading.release();
            await waitFor(() => expect(activity()).toHaveTextContent("none"));
            listGate = null;
            go("to transactions");
            expect(
                await screen.findByRole("button", { name: "Process all drafts (2)" }),
            ).toBeEnabled();
        },
        SLOW,
    );

    it(
        "gives the controls back after a failed add, with the typed amounts",
        async () => {
            transactions = [groceries()];
            const creation = held();
            gate = creation.promise;
            onWrite = () => json({ code: "INTERNAL_ERROR", message: "Database is down" }, 500);
            open("/transactions");
            await panel();
            fireEvent.change(amount("Netflix 2026-01"), { target: { value: "20" } });
            userEvent.click(addButton());
            await waitFor(() => expect(activity()).toHaveTextContent("adding"));
            creation.release();

            await screen.findByRole("alert", { name: "Due payments failed" });
            expect(activity()).toHaveTextContent("none");
            await waitFor(() => expect(addButton()).toBeEnabled());
            expect(await batchButton()).toBeEnabled();
            expect(await rowButton()).toBeEnabled();
            expect(amount("Netflix 2026-01")).toHaveValue("20");
        },
        SLOW,
    );

    it(
        "can't add while a transaction is processing, here or after moving to another page",
        async () => {
            transactions = [groceries()];
            const posting = held();
            gate = posting.promise;
            open("/transactions");
            await panel();
            userEvent.click(await rowButton());
            await waitFor(() => expect(writes).toHaveLength(1));
            expect(addButton()).toBeDisabled();
            expect(screen.getByText(/^Transactions are being processed/)).toBeInTheDocument();
            go("to panel");
            await panel();
            expect(addButton()).toBeDisabled();
            fireEvent.click(addButton());
            expect(paths()).toEqual(["/transactions/50/process"]);

            posting.release();
            await waitFor(() => expect(addButton()).toBeEnabled());
        },
        SLOW,
    );

    it(
        "can't add at any point of a batch, also between two drafts",
        async () => {
            transactions = [groceries(), { ...groceries(), id: 51 }];
            open("/transactions");
            await panel();
            userEvent.click(await batchButton());
            const seen: string[] = [];
            const observer = new MutationObserver(() => seen.push(activity().textContent!));
            observer.observe(activity(), { childList: true, characterData: true, subtree: true });
            userEvent.click(await screen.findByRole("button", { name: "Process all" }));
            await screen.findByRole("alert", { name: "Drafts processed" });
            await waitFor(() => expect(addButton()).toBeEnabled());
            observer.disconnect();
            expect(paths()).toEqual(["/transactions/50/process", "/transactions/51/process"]);
            // Held once for the whole run, not released and taken again for each draft.
            expect(seen).toEqual(["processing", "none"]);
        },
        SLOW,
    );
});

describe("an add that can't be confirmed (R1-23-F5, F7)", () => {
    const lost = () => {
        throw new TypeError("Failed to fetch");
    };
    /** The server stores the drafts, but none of its answers arrive; nor does the list. */
    function loseAnswers() {
        listFails = true;
        onWrite = () => {
            serveAdd();
            return lost();
        };
    }
    const unanswered = () => screen.findByRole("alert", { name: "Add not confirmed" });
    const unlisted = () => screen.findByRole("alert", { name: "Transactions need a refresh" });
    const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));
    const loaded = () => waitFor(() => expect(client.isFetching()).toBe(0));
    /** Loads the list the way coming back to the browser tab does. */
    async function returnToTab() {
        const before = reads.filter((path) => path === "/transactions").length;
        try {
            act(() => focusManager.setFocused(false));
            client.invalidateQueries({ queryKey: ["transactions"], refetchType: "none" });
            act(() => focusManager.setFocused(true));
            await waitFor(() =>
                expect(reads.filter((path) => path === "/transactions").length).toBe(before + 1),
            );
            await loaded();
        } finally {
            focusManager.setFocused(undefined);
        }
    }
    async function openWithGroceries() {
        transactions = [groceries()];
        open("/transactions");
        await panel();
        await rowButton();
    }
    async function expectHeld() {
        expect(await batchButton()).toBeDisabled();
        expect(await rowButton()).toBeDisabled();
        fireEvent.click(await batchButton());
        fireEvent.click(await rowButton());
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(new Set(paths())).toEqual(new Set(["/recurring-payments/due/drafts"]));
    }
    /** Every draft exists once, and the batch posts the memberships before the groceries. */
    async function processAllInOrder() {
        const all = await screen.findByRole("button", { name: "Process all drafts (3)" });
        await waitFor(() => expect(all).toBeEnabled());
        expect(transactions).toHaveLength(3);
        expect(new Set(addKeys).size).toBe(1);
        userEvent.click(all);
        userEvent.click(await screen.findByRole("button", { name: "Process all" }));
        await screen.findByRole("alert", { name: "Drafts processed" });
        const added = transactions.filter((t) => t.id !== 50).map((t) => t.id);
        expect(paths().filter((path) => path.endsWith("/process"))).toEqual(
            [...added, 50].map((id) => `/transactions/${id}/process`),
        );
    }

    it(
        "waits for a first attempt still running on the server, though the list already loads",
        async () => {
            await openWithGroceries();
            const commit = held();
            let attempts = 0;
            onWrite = async () => {
                const [key, request] = [addKeys[0], writes[0][2]];
                if (++attempts === 1) {
                    // The connection breaks; the server goes on and stores the drafts later.
                    commit.promise.then(() => serveAdd(key, request));
                    return lost();
                }
                await commit.promise; // The repeat waits for the first attempt's locks.
                return serveAdd(key, request);
            };
            userEvent.click(addButton());
            await waitFor(() => expect(attempts).toBe(2));

            await returnToTab();
            expect(transactions).toHaveLength(1);
            expect(activity()).toHaveTextContent("adding");
            await expectHeld();

            commit.release();
            await screen.findByRole("alert", { name: "Drafts added" });
            onWrite = null;
            await processAllInOrder();
        },
        SLOW,
    );

    it(
        "stays held when the repeat gives up waiting, until the user's own one is answered",
        async () => {
            await openWithGroceries();
            let attempts = 0;
            onWrite = () =>
                ++attempts === 1
                    ? lost()
                    : json({ code: "POSTING_CONFLICT", message: "Please retry." }, 409);
            userEvent.click(addButton());
            expect(await unanswered()).toHaveTextContent("Trying again never adds them twice.");

            // The list loads, without the drafts: that proves nothing.
            await returnToTab();
            expect(activity()).toHaveTextContent("unanswered");
            await expectHeld();
            press("Try again");
            await screen.findByText(/Still not confirmed: Please retry\./);
            await expectHeld();

            serveAdd(addKeys[0], writes[0][2]); // The first attempt commits.
            await returnToTab();
            expect(activity()).toHaveTextContent("unanswered");
            onWrite = null;
            press("Try again");
            expect(
                await screen.findByRole("alert", { name: "Recurring payments settled" }),
            ).toHaveTextContent("are added as drafts");
            expect(
                screen.queryByRole("alert", { name: "Due payments failed" }),
            ).not.toBeInTheDocument();
            await processAllInOrder();
        },
        SLOW,
    );

    it(
        "says so when the repeat is refused, and gives the controls back",
        async () => {
            await openWithGroceries();
            onWrite = lost;
            userEvent.click(addButton());
            await unanswered();
            onWrite = () =>
                json({ code: "RECURRING_PAYMENT_CHANGED", message: "Gym was changed." }, 409);
            press("Try again");
            expect(
                await screen.findByRole("alert", { name: "Recurring payments settled" }),
            ).toHaveTextContent("weren't added: Gym was changed.");
            expect(activity()).toHaveTextContent("none");
            expect(await rowButton()).toBeEnabled();
            expect(addButton()).toBeEnabled();
        },
        SLOW,
    );

    it(
        "doesn't claim nothing was added when a draft was deleted meanwhile (R1-23-F8)",
        async () => {
            await openWithGroceries();
            onWrite = lost;
            userEvent.click(addButton());
            await unanswered();
            const message = "These recurring payments were already added, but one was deleted.";
            onWrite = () => json({ code: "RECURRING_DRAFTS_DELETED", message }, 409);
            press("Try again");
            const settled = await screen.findByRole("alert", {
                name: "Recurring payments settled",
            });
            expect(settled).toHaveTextContent(message);
            expect(settled).not.toHaveTextContent("weren't added");
            expect(activity()).toHaveTextContent("none");
            expect(await rowButton()).toBeEnabled();
        },
        SLOW,
    );

    it(
        "holds until both the add is answered and the list is loaded, then runs in date order",
        async () => {
            await openWithGroceries();
            loseAnswers();
            userEvent.click(addButton());
            expect(await unanswered()).toHaveTextContent("Nothing can be processed until that");
            await expectHeld();
            press("Try again");
            await screen.findByText(/Still not confirmed: The server didn't answer\./);
            await expectHeld();

            onWrite = null; // Answers arrive again, but the list still can't be loaded.
            press("Try again");
            await unlisted();
            await expectHeld();
            const asked = addKeys.length;
            press("Refresh transactions");
            await screen.findByText(/still couldn't be loaded/);
            await expectHeld();

            listFails = false;
            press("Refresh transactions");
            await waitFor(() => expect(activity()).toHaveTextContent("none"));
            expect(addKeys).toHaveLength(asked); // Already answered: only the list was needed.
            await processAllInOrder();
        },
        SLOW,
    );

    it(
        "still holds after moving to another page and back, where it can also be settled",
        async () => {
            await openWithGroceries();
            loseAnswers();
            userEvent.click(addButton());
            await unanswered();

            go("to panel"); // Nothing is due any more, but the panel still says why.
            await unanswered();
            listFails = false;
            go("to transactions");
            await unanswered();
            await loaded();
            await expectHeld();

            go("to panel");
            await unanswered();
            onWrite = null;
            press("Try again");
            await screen.findByRole("alert", { name: "Recurring payments settled" });
            expect(activity()).toHaveTextContent("none");
            go("to transactions");
            await processAllInOrder();
        },
        SLOW,
    );

    it(
        "once answered, ends when the list loads by itself, but not by a draft put into the old one",
        async () => {
            await openWithGroceries();
            listFails = true;
            onWrite = () => {
                serveAdd();
                return json({ code: "INTERNAL_ERROR", message: "Failed after storing" }, 500);
            };
            userEvent.click(addButton());
            await unlisted();
            await loaded();

            act(() => {
                client.setQueryData(["transactions"], [groceries(), { ...groceries(), id: 51 }]);
            });
            await waitFor(() =>
                expect(screen.getAllByRole("button", { name: "process" })).toHaveLength(2),
            );
            expect(activity()).toHaveTextContent("unconfirmed");

            listFails = false;
            await returnToTab();
            await waitFor(() => expect(activity()).toHaveTextContent("none"));
            expect(
                await screen.findByRole("button", { name: "Process all drafts (3)" }),
            ).toBeEnabled();
        },
        SLOW,
    );

    it(
        "also holds when the drafts were confirmed but the list was never loaded",
        async () => {
            listFails = true;
            open("/panel");
            await panel();
            userEvent.click(addButton());
            await screen.findByRole("alert", { name: "Drafts added" });
            await unlisted();
            expect(activity()).toHaveTextContent("unconfirmed");
        },
        SLOW,
    );

    it.each([
        ["a server error", 500, "INTERNAL_ERROR", "unconfirmed", 0],
        ["an answer that isn't the server's own", 502, undefined, "unanswered", 0],
        ["a month already added elsewhere", 409, "RECURRING_MONTH_RECORDED", "unconfirmed", 0],
        ["a changed payment", 409, "RECURRING_PAYMENT_CHANGED", "none", 3],
        ["an inactive account", 409, "RECURRING_ACCOUNT_INACTIVE", "none", 3],
        ["an invalid request", 400, "VALIDATION_ERROR", "none", 3],
    ])(
        "after %s, with the list out of reach (%s %s): %s",
        async (_name, status, code, state, usable) => {
            await openWithGroceries();
            fireEvent.change(amount("Netflix 2026-01"), { target: { value: "20" } });
            listFails = true;
            onWrite = () => json({ code, message: "Refused" }, status);
            userEvent.click(addButton());
            await screen.findByRole("alert", { name: "Due payments failed" });
            await loaded();
            expect(activity()).toHaveTextContent(state);
            const buttons = [addButton(), await rowButton(), await batchButton()];
            expect(buttons.filter((b) => !b.hasAttribute("disabled"))).toHaveLength(usable);
            expect(amount("Netflix 2026-01")).toHaveValue("20");
        },
        SLOW,
    );

    it.each([
        ["a server error", 500, "INTERNAL_ERROR", "unanswered"],
        ["a lock wait that ran out", 409, "POSTING_CONFLICT", "unanswered"],
        ["a refusal", 409, "RECURRING_NOT_DUE", "none"],
    ])("a repeat answered with %s (%s %s) leaves it %s", async (_name, status, code, state) => {
        await openWithGroceries();
        let attempts = 0;
        onWrite = () => (++attempts === 1 ? lost() : json({ code, message: "Refused" }, status));
        userEvent.click(addButton());
        await screen.findByRole("alert", { name: "Due payments failed" });
        await loaded();
        expect(attempts).toBe(2);
        expect(activity()).toHaveTextContent(state);
    });
});

describe("a payment changed after it was listed (R1-23-F2)", () => {
    it(
        "says so, shows the new details, keeps typed amounts and adds the new version",
        async () => {
            open("/transactions");
            await panel();
            fireEvent.change(amount("Gym 2026-01"), { target: { value: "31" } });
            onWrite = () => {
                due = due.map((d) =>
                    d.name === "Gym"
                        ? { ...d, date: "2026-01-20", accountName: "Joint", revision: "rev-1b" }
                        : d,
                );
                return json(
                    { code: "RECURRING_PAYMENT_CHANGED", message: "Gym was changed after…" },
                    409,
                );
            };
            userEvent.click(addButton());
            expect(
                await screen.findByRole("alert", { name: "Due payments failed" }),
            ).toHaveTextContent("Gym was changed after…");
            expect(await screen.findByText("Joint")).toBeInTheDocument();
            expect(screen.getByText("2026-01-20")).toBeInTheDocument();
            expect(amount("Gym 2026-01")).toHaveValue("31");

            onWrite = null;
            userEvent.click(addButton());
            await screen.findByRole("alert", { name: "Drafts added" });
            expect(writes[1][2].payments[0]).toEqual({
                recurringPaymentId: 1,
                month: "2026-01",
                amount: 31,
                revision: "rev-1b",
            });
        },
        SLOW,
    );
});

describe("account changes reach the Due panel (R1-23-F3)", () => {
    const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));
    const gym = () => screen.getByRole("checkbox", { name: "Add Gym 2026-01" });

    it.each(["/", "/transactions"])(
        "deactivated, reactivated and renamed accounts show at once on %s",
        async (path) => {
            open(path);
            await panel();
            expect(gym()).toBeEnabled();
            press("Deactivate");
            await waitFor(() => expect(gym()).toBeDisabled());
            expect(screen.getAllByText(/this account is inactive/)).toHaveLength(2);
            press("Reactivate");
            await waitFor(() => expect(gym()).toBeEnabled());
            expect(gym()).toBeChecked();
            press("Rename");
            await waitFor(() =>
                expect(
                    within(screen.getByRole("row", { name: /Gym/ })).getByText("Everyday"),
                ).toBeInTheDocument(),
            );
        },
        SLOW,
    );

    it(
        "also when the change is made on another page",
        async () => {
            open("/transactions");
            await panel();
            go("to panel");
            await panel();
            press("Deactivate");
            await waitFor(() => expect(gym()).toBeDisabled());
            go("to transactions");
            await panel();
            expect(gym()).toBeDisabled();
        },
        SLOW,
    );

    it(
        "refetches only the accounts and what is due",
        async () => {
            open("/transactions");
            await panel();
            await waitFor(() => expect(reads).toContain("/products"));
            reads = [];
            press("Rename");
            await waitFor(() => expect(reads).toHaveLength(2));
            await screen.findAllByText("Everyday");
            expect(reads.map((path) => path.split("?")[0]).sort()).toEqual([
                "/accounts",
                "/recurring-payments/due",
            ]);
        },
        SLOW,
    );
});
