import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TransactionWorkspace } from "./TransactionWorkspace";
import { TransactionsList } from "../TransactionsList";
import {
    AccountTypeEnum,
    CurrencyEnum,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";

// Full MUI forms: a few take over 3 s alone, and more under a parallel full run.
jest.setTimeout(20000);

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
];
const stores = [{ id: 7, name: "Corner Market", url: "", active: true }];

function transaction(overrides: Partial<TransactionJson>): TransactionJson {
    return {
        id: 5,
        date: "2026-12-01T00:00:00.000Z" as unknown as Date,
        type: TransactionTypeEnum.EXPENSE,
        notes: "weekly groceries",
        processed: false,
        items: [],
        payAccountId: 2,
        counterpartyAccountId: null,
        storeId: 7,
        personId: null,
        refundOfId: null,
        subtotal: 20,
        taxTotal: 1.5,
        grandTotal: 21.5,
        amount: 0,
        ...overrides,
    };
}

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply>;
let fetchMock: jest.SpyInstance;

/** Answers by URL suffix; list endpoints the page loads in the background default to []. */
function mockApi(extra: Record<string, Reply> = {}) {
    routes = {
        "/api/accounts": { status: 200, body: accounts },
        "/api/stores": { status: 200, body: stores },
        ...extra,
    };
    fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (input) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const reply = routes[path] ?? { status: 200, body: [] };
        return new Response(JSON.stringify(reply.body), {
            status: reply.status,
            headers: { "Content-Type": "application/json" },
        });
    });
}

const Location = () => {
    const { pathname, search } = useLocation();
    return <div data-testid="location">{pathname + search}</div>;
};

function renderAt(path: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/transactions" element={<p>Transactions list</p>} />
                    <Route path="/transactions/new" element={<TransactionWorkspace />} />
                    <Route path="/transactions/:id" element={<TransactionWorkspace />} />
                </Routes>
                <Location />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

afterEach(() => jest.restoreAllMocks());

describe("/transactions/new", () => {
    beforeEach(() => mockApi());

    it("shows Manual Entry as the selected mode, and Scan Receipt unavailable with the reason", () => {
        renderAt("/transactions/new");
        expect(screen.getByRole("heading", { name: "New Transaction" })).toBeInTheDocument();
        const modes = screen.getByRole("radiogroup", { name: "Entry mode" });
        const manual = within(modes).getByRole("radio", { name: "Manual Entry" });
        expect(manual).toBeChecked();
        const scan = within(modes).getByRole("radio", { name: "Scan Receipt" });
        expect(scan).not.toBeChecked();
        expect(scan).toHaveAttribute("aria-disabled", "true");
        expect(scan).toHaveAccessibleDescription("Coming in Release 2.");
        // A mode, not an action: neither card is a button that does nothing.
        expect(screen.queryByRole("button", { name: /Manual Entry|Scan Receipt/ })).toBeNull();
    });

    it("offers every type in one select, with Expense selected by default", () => {
        renderAt("/transactions/new");
        const select = screen.getByRole("combobox", { name: "Type" });
        expect(select).toHaveTextContent("Expense");
        expect(screen.getByRole("heading", { name: "Expense" })).toBeInTheDocument();

        fireEvent.mouseDown(select);
        const options = within(screen.getByRole("listbox")).getAllByRole("option");
        expect(options.map((option) => option.textContent)).toEqual([
            "Expense",
            "Income",
            "Transfer",
            "Credit payment",
        ]);
        expect(screen.getByRole("option", { name: "Expense" })).toHaveAttribute(
            "aria-selected",
            "true",
        );
        fireEvent.click(screen.getByRole("option", { name: "Income" }));
        expect(screen.getByRole("heading", { name: "Income" })).toBeInTheDocument();
        expect(screen.getByRole("combobox", { name: "Type" })).toHaveTextContent("Income");

        fireEvent.mouseDown(screen.getByRole("combobox", { name: "Type" }));
        fireEvent.click(screen.getByRole("option", { name: "Expense" }));
        expect(screen.getByRole("heading", { name: "Expense" })).toBeInTheDocument();
    });

    it("starts as the type in ?type=, and falls back to Expense for one it can't start as", () => {
        const { unmount } = renderAt("/transactions/new?type=Transfer");
        expect(screen.getByRole("heading", { name: "Transfer" })).toBeInTheDocument();
        unmount();

        renderAt("/transactions/new?type=Refund");
        expect(screen.getByRole("heading", { name: "Expense" })).toBeInTheDocument();
    });

    it("shows the quick expense form for Expense, with item rows inline instead of the classic form", () => {
        renderAt("/transactions/new");
        const form = screen.getByRole("form", { name: "Quick expense" });
        expect(
            within(form).getByRole("button", { name: "Add item (optional)" }),
        ).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /classic form/ })).not.toBeInTheDocument();
    });

    it.each([
        ["Income", "Income"],
        ["Transfer", "Transfer"],
        ["Credit_Payment", "Credit payment"],
    ])("enters %s in the workspace, with no classic form", (type, label) => {
        renderAt(`/transactions/new?type=${type}`);
        expect(screen.getByRole("form", { name: label })).toBeInTheDocument();
        expect(screen.queryByRole("form", { name: "Quick expense" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /classic/ })).not.toBeInTheDocument();
    });

    it("opens the refund form for ?type=Refund&refundOf=<id>, without the type selector", async () => {
        mockApi({
            "/api/transactions/5": { status: 200, body: transaction({ processed: true }) },
            "/api/transactions/5/refundable": {
                status: 200,
                body: { transactionId: 5, grandTotal: 21.5, refunded: 0, remaining: 21.5 },
            },
        });
        renderAt("/transactions/new?type=Refund&refundOf=5");
        expect(screen.getByRole("heading", { name: "Refund" })).toBeInTheDocument();
        expect(await screen.findByRole("form", { name: "Refund" })).toBeInTheDocument();
        expect(screen.getByText("Refunding expense #5")).toBeInTheDocument();
        expect(screen.queryByRole("combobox", { name: "Type" })).not.toBeInTheDocument();
    });

    it("falls back to Expense when the refund names no usable expense id", () => {
        renderAt("/transactions/new?type=Refund&refundOf=abc");
        expect(screen.getByRole("heading", { name: "Expense" })).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalledWith(
            expect.stringContaining("/api/transactions/abc"),
        );
    });
});

describe("/transactions/:id", () => {
    it("opens a draft in its workspace form, filled in as saved, with no refund", async () => {
        mockApi({
            "/api/transactions/5": {
                status: 200,
                body: transaction({
                    items: [
                        {
                            id: 1,
                            description: "Milk",
                            quantity: 2,
                            unitPrice: 4.5,
                            lineTotal: 9,
                            transactionId: 5,
                            variantId: null,
                            categoryId: null,
                            brandId: null,
                        },
                    ],
                }),
            },
        });
        renderAt("/transactions/5");

        expect(await screen.findByText("Draft")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Transaction #5" })).toBeInTheDocument();
        const form = screen.getByRole("form", { name: "Quick expense" });
        const box = (name: RegExp) => within(form).getByRole("textbox", { name });
        await waitFor(() =>
            expect(within(form).getByRole("combobox", { name: /Pay account/ })).toHaveValue("Visa"),
        );
        expect(screen.getByLabelText(/^Date/)).toHaveValue("2026-12-01");
        expect(box(/^Total/)).toHaveValue("21.50");
        expect(box(/^Tax/)).toHaveValue("1.50");
        expect(box(/^Notes/)).toHaveValue("weekly groceries");
        await waitFor(() =>
            expect(within(form).getByRole("combobox", { name: "Store" })).toHaveValue(
                "Corner Market",
            ),
        );
        const item = within(screen.getByRole("group", { name: "Item 1" }));
        expect(item.getByRole("textbox", { name: "Description" })).toHaveValue("Milk");
        expect(item.getByRole("textbox", { name: "Qty" })).toHaveValue("2");
        expect(item.getByRole("textbox", { name: "Unit price" })).toHaveValue("4.50");
        expect(item.getByRole("textbox", { name: "Line total" })).toHaveValue("9.00");

        expect(screen.getByRole("button", { name: "Delete draft" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /classic/ })).not.toBeInTheDocument();
        // A draft can't be refunded.
        expect(screen.queryByRole("link", { name: /Refund/ })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Refund/ })).not.toBeInTheDocument();
        // A stored transaction's type is fixed here; the new-entry selectors don't appear.
        expect(screen.queryByRole("combobox", { name: "Other type" })).not.toBeInTheDocument();
    });

    it("shows a processed expense read-only, with a Refund action", async () => {
        mockApi({
            "/api/transactions/5": { status: 200, body: transaction({ processed: true }) },
            "/api/transactions/5/refundable": {
                status: 200,
                body: { transactionId: 5, grandTotal: 21.5, refunded: 0, remaining: 21.5 },
            },
        });
        renderAt("/transactions/5");

        expect(await screen.findByText("Processed · read-only")).toBeInTheDocument();
        // Processed transactions are permanent: no delete, no edit.
        expect(screen.queryByRole("button", { name: "Delete draft" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /classic/ })).not.toBeInTheDocument();
        // Save & Process replaced the classic one-click refund (R1-17).
        expect(screen.getByRole("link", { name: "Refund" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Refund now/ })).not.toBeInTheDocument();
        // Read-only: the summary, not a form.
        expect(screen.queryByRole("form")).not.toBeInTheDocument();
        expect(screen.getByText("21.50")).toBeInTheDocument();
    });

    it("opens the workspace refund form from a processed expense's Refund", async () => {
        mockApi({
            "/api/transactions/5": { status: 200, body: transaction({ processed: true }) },
            "/api/transactions/5/refundable": {
                status: 200,
                body: { transactionId: 5, grandTotal: 21.5, refunded: 0, remaining: 21.5 },
            },
        });
        renderAt("/transactions/5");
        fireEvent.click(await screen.findByRole("link", { name: "Refund" }));
        expect(screen.getByTestId("location")).toHaveTextContent(
            "/transactions/new?type=Refund&refundOf=5",
        );
        expect(await screen.findByRole("form", { name: "Refund" })).toBeInTheDocument();
    });

    it("offers no Refund on a processed transaction that isn't an expense", async () => {
        mockApi({
            "/api/transactions/5": {
                status: 200,
                body: transaction({
                    type: TransactionTypeEnum.INCOME,
                    processed: true,
                    payAccountId: null,
                    counterpartyAccountId: 1,
                    storeId: null,
                    subtotal: 0,
                    taxTotal: 0,
                    grandTotal: 0,
                    amount: 1200,
                }),
            },
        });
        renderAt("/transactions/5");

        expect(await screen.findByText("Processed · read-only")).toBeInTheDocument();
        expect(screen.getByText("1200.00")).toBeInTheDocument();
        expect(await screen.findByText("Chequing")).toBeInTheDocument();
        // Only expenses can be refunded: no refund link or button.
        expect(screen.queryByRole("link", { name: /Refund/ })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Refund/ })).not.toBeInTheDocument();
    });

    it("says when a transaction doesn't exist", async () => {
        mockApi({ "/api/transactions/404": { status: 404, body: { code: "NOT_FOUND" } } });
        renderAt("/transactions/404");
        expect(await screen.findByText("Transaction #404 was not found.")).toBeInTheDocument();
    });

    it.each([
        ["not a number", "abc"],
        ["zero", "0"],
        ["past the safe integer range", "9007199254740993"],
        ["so large it becomes Infinity", "9".repeat(400)],
    ])("treats an id that is %s as not found, without asking the server", (_label, rawId) => {
        mockApi();
        renderAt(`/transactions/${rawId}`);
        expect(screen.getByText(`Transaction #${rawId} was not found.`)).toBeInTheDocument();
        const urls = fetchMock.mock.calls.map(([url]) => String(url));
        expect(urls.filter((url) => /\/api\/transactions\/[^/]+$/.test(url))).toEqual([]);
    });

    it("shows a load failure with the server's message, and retries", async () => {
        mockApi({
            "/api/transactions/5": { status: 500, body: { message: "Database unavailable" } },
        });
        renderAt("/transactions/5");
        expect(await screen.findByText("Database unavailable")).toBeInTheDocument();

        routes["/api/transactions/5"] = { status: 200, body: transaction({}) };
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByText("Draft")).toBeInTheDocument();
    });

    it("goes back to the list", async () => {
        mockApi({ "/api/transactions/5": { status: 200, body: transaction({}) } });
        renderAt("/transactions/5");
        fireEvent.click(await screen.findByRole("link", { name: "Back to transactions" }));
        expect(screen.getByTestId("location")).toHaveTextContent(/^\/transactions$/);
    });
});

describe("entry points from the list", () => {
    it("opens a row in the workspace", async () => {
        mockApi();
        const client = new QueryClient();
        render(
            <QueryClientProvider client={client}>
                <MemoryRouter initialEntries={["/transactions"]}>
                    <TransactionsList
                        transactions={[transaction({ id: 42 })]}
                        products={[]}
                        accounts={accounts}
                        onDelete={jest.fn()}
                        processTransaction={jest.fn()}
                        processingId={null}
                        processBlocked={null}
                        isLoading={false}
                    />
                    <Location />
                </MemoryRouter>
            </QueryClientProvider>,
        );
        fireEvent.click(screen.getByRole("button", { name: "Open transaction 42" }));
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/42"),
        );
    });
});
