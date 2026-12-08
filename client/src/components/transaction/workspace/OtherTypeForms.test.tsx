import { ReactElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceReferencesProvider } from "./workspaceReferences";
import { AmountEntryForm } from "./AmountEntryForm";
import { RefundForm } from "./RefundForm";
import { todayLocal } from "./quickExpense";
import {
    AccountTypeEnum,
    CurrencyEnum,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";

// Full MUI forms: a few take over 3 s alone, and more under a parallel full run.
jest.setTimeout(20000);

const account = (id: number, name: string, accountType: AccountTypeEnum, active = true) => ({
    id,
    name,
    accountType,
    currency: CurrencyEnum.CAD,
    active,
});
const allAccounts = [
    account(1, "Chequing", AccountTypeEnum.DEBIT),
    account(2, "Visa", AccountTypeEnum.CREDIT),
    account(3, "Wallet", AccountTypeEnum.CASH),
    account(4, "Savings", AccountTypeEnum.SAVING),
    account(5, "Old savings", AccountTypeEnum.SAVING, false),
    account(6, "Amex", AccountTypeEnum.CREDIT),
];
let accounts: unknown[];

interface Sent {
    method: string;
    path: string;
    body: unknown;
}
let sent: Sent[];
let createReply: () => Promise<Response>;
/** Replies for GET paths beyond the account list. */
let routes: Record<string, () => Response>;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
    sent = [];
    accounts = allAccounts;
    routes = {};
    createReply = async () => json(201, { id: 77 });
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const method = init?.method ?? "GET";
        sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (method === "POST" && path === "/api/transactions") return createReply();
        if (routes[path]) return routes[path]();
        if (path === "/api/accounts") return json(200, accounts);
        return json(200, []);
    });
});
afterEach(() => jest.restoreAllMocks());

const posts = () => sent.filter((r) => r.method === "POST");
const Location = () => <div data-testid="location">{useLocation().pathname}</div>;

function renderAt(element: ReactElement) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={["/transactions/new"]}>
                <Routes>
                    <Route
                        path="/transactions/new"
                        element={
                            <WorkspaceReferencesProvider>{element}</WorkspaceReferencesProvider>
                        }
                    />
                    <Route path="/transactions/:id" element={<p>Saved transaction page</p>} />
                </Routes>
                <Location />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

const picker = (name: string) => screen.getByRole("combobox", { name: new RegExp(`^${name}`) });
const amount = () => screen.getByRole("textbox", { name: /^Amount/ });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

async function optionsOf(name: string) {
    fireEvent.mouseDown(picker(name));
    const options = await screen.findAllByRole("option");
    const names = options.map((o) => ({
        name: o.textContent,
        disabled: o.getAttribute("aria-disabled") === "true",
    }));
    fireEvent.keyDown(picker(name), { key: "Escape" });
    return names;
}

async function choose(name: string, option: string) {
    userEvent.type(picker(name), option.slice(0, 3));
    await screen.findByRole("option", { name: new RegExp(`^${option}`) });
    userEvent.type(picker(name), "{enter}");
}

describe("Income", () => {
    const renderIncome = () => renderAt(<AmountEntryForm type={TransactionTypeEnum.INCOME} />);

    it("deposits into an active debit, cash or saving account, never a credit card", async () => {
        renderIncome();
        expect(screen.queryByRole("combobox", { name: /^From/ })).not.toBeInTheDocument();
        await waitFor(() => expect(picker("Deposit to")).toHaveFocus());
        expect((await optionsOf("Deposit to")).map((o) => o.name)).toEqual([
            "ChequingDebit",
            "SavingsSaving",
            "WalletCash",
        ]);
    });

    it("saves a draft with the amount in `amount` and goes to it", async () => {
        renderIncome();
        await choose("Deposit to", "Chequing");
        userEvent.type(amount(), "1500,5");
        userEvent.type(screen.getByRole("textbox", { name: "Notes" }), " pay ");
        userEvent.type(amount(), "{enter}"); // Enter submits

        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toEqual({
            id: 0,
            date: new Date(todayLocal()).toISOString(),
            type: "Income",
            notes: "pay",
            processed: false,
            items: [],
            payAccountId: null,
            counterpartyAccountId: 1,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: 0,
            taxTotal: 0,
            grandTotal: 0,
            amount: 1500.5,
        });
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/77"),
        );
    });

    it("refuses to save without the required fields: shows why, goes to the first, sends nothing", async () => {
        renderIncome();
        await screen.findByText("Save Draft");
        userEvent.clear(screen.getByLabelText(/^Date/));
        save();
        expect(await screen.findByText("Enter a date")).toBeInTheDocument();
        expect(screen.getByText("Choose the account it goes into")).toBeInTheDocument();
        expect(screen.getByText("Enter the amount")).toBeInTheDocument();
        await waitFor(() => expect(screen.getByLabelText(/^Date/)).toHaveFocus());
        expect(posts()).toEqual([]);
    });
});

describe("Transfer", () => {
    const renderTransfer = () => renderAt(<AmountEntryForm type={TransactionTypeEnum.TRANSFER} />);

    it("moves money between debit, cash and saving accounts, not into the source", async () => {
        renderTransfer();
        await waitFor(() => expect(picker("From")).toHaveFocus());
        expect((await optionsOf("From")).map((o) => o.name)).toEqual([
            "ChequingDebit",
            "SavingsSaving",
            "WalletCash",
        ]);
        await choose("From", "Chequing");
        expect(await optionsOf("To")).toEqual([
            { name: "ChequingDebit", disabled: true },
            { name: "SavingsSaving", disabled: false },
            { name: "WalletCash", disabled: false },
        ]);

        await choose("To", "Savings");
        userEvent.type(amount(), "250{enter}");
        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toMatchObject({
            type: "Transfer",
            payAccountId: 1,
            counterpartyAccountId: 4,
            amount: 250,
            grandTotal: 0,
        });
    });

    it("refuses the same account on both sides", async () => {
        renderTransfer();
        await choose("To", "Wallet");
        await choose("From", "Wallet"); // picked after, so the To list couldn't stop it
        userEvent.type(amount(), "5");
        save();
        expect(
            await screen.findByText("Choose a different account from the one it comes from"),
        ).toBeInTheDocument();
        expect(posts()).toEqual([]);
    });
});

describe("Credit payment", () => {
    const renderPayment = () =>
        renderAt(<AmountEntryForm type={TransactionTypeEnum.CREDIT_PAYMENT} />);

    it("pays a credit card from a debit, cash or saving account", async () => {
        renderPayment();
        expect((await optionsOf("Pay from")).map((o) => o.name)).toEqual([
            "ChequingDebit",
            "SavingsSaving",
            "WalletCash",
        ]);
        // Only one account type fits, so the options don't repeat it.
        expect((await optionsOf("Credit card")).map((o) => o.name)).toEqual(["Amex", "Visa"]);

        await choose("Pay from", "Chequing");
        await choose("Credit card", "Visa");
        userEvent.type(amount(), "480.25{enter}");
        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toMatchObject({
            type: "Credit_Payment",
            payAccountId: 1,
            counterpartyAccountId: 2,
            amount: 480.25,
        });
    });

    it("says when there's no credit card to pay", async () => {
        accounts = allAccounts.filter((a) => a.accountType !== AccountTypeEnum.CREDIT);
        renderPayment();
        expect(
            await screen.findByText(/No active Credit account for “Credit card”/),
        ).toBeInTheDocument();
    });
});

describe("saving and loading problems", () => {
    const renderTransfer = () => renderAt(<AmountEntryForm type={TransactionTypeEnum.TRANSFER} />);
    async function fillTransfer() {
        renderTransfer();
        await choose("From", "Chequing");
        await choose("To", "Wallet");
        userEvent.type(amount(), "20");
    }

    it("keeps what was typed and shows the server's reason, then saves on retry", async () => {
        createReply = async () =>
            json(400, { code: "VALIDATION_ERROR", message: "Pay account is not active" });
        await fillTransfer();
        save();
        expect(await screen.findByText("Pay account is not active")).toBeInTheDocument();
        expect(amount()).toHaveValue("20");
        expect(picker("From")).toHaveValue("Chequing");

        createReply = async () => json(201, { id: 81 });
        save();
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/81"),
        );
        expect(posts()).toHaveLength(2);
    });

    it("sends one request however often Save is pressed while saving", async () => {
        let release: (r: Response) => void = () => {};
        createReply = () => new Promise((resolve) => (release = resolve));
        await fillTransfer();
        const form = screen.getByRole("form", { name: "Transfer" });
        fireEvent.submit(form);
        fireEvent.submit(form);
        fireEvent.submit(form);
        expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
        fireEvent.submit(form);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(posts()).toHaveLength(1);
        release(json(201, { id: 82 }));
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/82"),
        );
    });

    it("says when accounts can't be loaded, and retries", async () => {
        routes["/api/accounts"] = () => json(500, { message: "Database unavailable" });
        renderTransfer();
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent(
            "Couldn't load accounts. It can't be saved until they load.",
        );

        delete routes["/api/accounts"];
        fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
        await choose("From", "Chequing");
    });
});

describe("Refund", () => {
    const original = {
        id: 40,
        date: "2026-12-01T00:00:00.000Z",
        type: TransactionTypeEnum.EXPENSE,
        notes: "lamp",
        processed: true,
        items: [],
        payAccountId: 2,
        counterpartyAccountId: null,
        storeId: 7,
        personId: 4,
        refundOfId: null,
        subtotal: 17.39,
        taxTotal: 2.6,
        grandTotal: 19.99,
        amount: 0,
    } as unknown as TransactionJson;
    const refundable = (refunded: number, remaining: number) => () =>
        json(200, { transactionId: 40, grandTotal: 19.99, refunded, remaining });
    const total = () => screen.getByRole("textbox", { name: /^Refund total/ });
    const renderRefund = (tx: unknown = original) => {
        routes["/api/transactions/40"] = () => json(200, tx);
        renderAt(<RefundForm refundOfId={40} />);
    };

    it("shows the original, what is left to refund and where the money goes", async () => {
        routes["/api/transactions/40/refundable"] = refundable(5, 14.99);
        renderRefund();
        expect(await screen.findByText("Refunding expense #40")).toBeInTheDocument();
        const summary = screen.getByRole("region", { name: "Expense #40" });
        expect(within(summary).getByText("19.99")).toBeInTheDocument();
        expect(within(summary).getByText("lamp")).toBeInTheDocument();
        expect(await screen.findByLabelText("Left to refund")).toHaveTextContent(
            "14.99 of 19.99 is left to refund (5.00 already refunded). Draft refunds don't count until they are processed.",
        );
        expect(await screen.findByText("At most 14.99")).toBeInTheDocument();
        expect(await screen.findAllByText("Visa")).not.toHaveLength(0);
        expect(total()).toHaveFocus();
    });

    it("caps the refund at what is left: shows why and sends nothing", async () => {
        routes["/api/transactions/40/refundable"] = refundable(5, 14.99);
        renderRefund();
        await screen.findByText("At most 14.99");
        userEvent.type(total(), "15");
        save();
        expect(await screen.findByText("Only 14.99 is left to refund")).toBeInTheDocument();
        expect(total()).toHaveFocus();
        expect(posts()).toEqual([]);
    });

    it("refunds the rest in one click and saves a draft back to the original account", async () => {
        routes["/api/transactions/40/refundable"] = refundable(5, 14.99);
        renderRefund();
        fireEvent.click(await screen.findByRole("button", { name: "Refund all 14.99" }));
        expect(total()).toHaveValue("14.99");
        userEvent.type(screen.getByRole("textbox", { name: /^Tax/ }), "1.95");
        expect(screen.getByLabelText("Refund subtotal")).toHaveTextContent("13.04");
        userEvent.type(screen.getByRole("textbox", { name: "Notes" }), "broken");
        save();

        await waitFor(() => expect(posts()).toHaveLength(1));
        expect(posts()[0].body).toEqual({
            id: 0,
            date: new Date(todayLocal()).toISOString(),
            type: "Refund",
            notes: "broken",
            processed: false,
            items: [],
            payAccountId: null,
            counterpartyAccountId: 2,
            storeId: 7,
            personId: 4,
            refundOfId: 40,
            subtotal: 13.04,
            taxTotal: 1.95,
            grandTotal: 14.99,
            amount: 0,
        });
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/77"),
        );
    });

    it("says when nothing is left to refund and refuses to save", async () => {
        routes["/api/transactions/40/refundable"] = refundable(19.99, 0);
        renderRefund();
        expect(await screen.findByLabelText("Left to refund")).toHaveTextContent(
            "0.00 of 19.99 is left to refund",
        );
        expect(screen.queryByRole("button", { name: /Refund all/ })).not.toBeInTheDocument();
        userEvent.type(total(), "1");
        save();
        expect(await screen.findByText("Nothing is left to refund")).toBeInTheDocument();
        expect(posts()).toEqual([]);
    });

    it("still saves when the remaining amount can't load, and shows the server's verdict", async () => {
        routes["/api/transactions/40/refundable"] = () =>
            json(500, { message: "Database unavailable" });
        createReply = async () =>
            json(409, {
                code: "REFUND_EXCEEDS_REMAINING",
                message:
                    "Refund of 25.00 exceeds the remaining refundable amount 14.99 of transaction [id=40]",
            });
        renderRefund();
        expect(
            await screen.findByText(
                /Couldn't load how much is left to refund: Database unavailable/,
            ),
        ).toBeInTheDocument();
        userEvent.type(total(), "25");
        save();
        expect(
            await screen.findByText(/exceeds the remaining refundable amount 14.99/),
        ).toBeInTheDocument();
        expect(total()).toHaveValue("25");
        expect(posts()).toHaveLength(1);
    });

    it("retries loading the remaining amount", async () => {
        routes["/api/transactions/40/refundable"] = () =>
            json(500, { message: "Database unavailable" });
        renderRefund();
        await screen.findByText(/Couldn't load how much is left to refund/);
        routes["/api/transactions/40/refundable"] = refundable(0, 19.99);
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByLabelText("Left to refund")).toHaveTextContent(
            "19.99 of 19.99 is left to refund.",
        );
    });

    it("sends one request however often Save is pressed while saving", async () => {
        routes["/api/transactions/40/refundable"] = refundable(0, 19.99);
        let release: (r: Response) => void = () => {};
        createReply = () => new Promise((resolve) => (release = resolve));
        renderRefund();
        await screen.findByText("At most 19.99");
        userEvent.type(total(), "3");
        const form = screen.getByRole("form", { name: "Refund" });
        fireEvent.submit(form);
        fireEvent.submit(form);
        expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
        fireEvent.submit(form);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(posts()).toHaveLength(1);
        release(json(201, { id: 90 }));
        await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/transactions/90"),
        );
    });

    it.each([
        ["a draft expense", { ...original, processed: false }, "still a draft"],
        ["an income", { ...original, type: TransactionTypeEnum.INCOME }, "not an expense"],
    ])("won't refund %s, and links to it", async (_label, tx, reason) => {
        renderRefund(tx);
        expect(
            await screen.findByText(
                new RegExp(`Only a processed expense can be refunded; #40 is ${reason}`),
            ),
        ).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Open #40" })).toHaveAttribute(
            "href",
            "/transactions/40",
        );
        expect(screen.queryByRole("form", { name: "Refund" })).not.toBeInTheDocument();
        expect(sent.some((r) => r.path.endsWith("/refundable"))).toBe(false);
    });

    it("says when the expense doesn't exist", async () => {
        routes["/api/transactions/40"] = () => json(404, { code: "NOT_FOUND" });
        renderAt(<RefundForm refundOfId={40} />);
        expect(
            await screen.findByText(
                "Transaction #40 was not found, so there is nothing to refund.",
            ),
        ).toBeInTheDocument();
    });

    it("shows a load failure for the expense, and retries", async () => {
        routes["/api/transactions/40"] = () => json(500, { message: "Database unavailable" });
        renderAt(<RefundForm refundOfId={40} />);
        expect(
            await screen.findByText("Couldn't load expense #40: Database unavailable"),
        ).toBeInTheDocument();
        routes["/api/transactions/40"] = () => json(200, original);
        routes["/api/transactions/40/refundable"] = refundable(0, 19.99);
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByRole("form", { name: "Refund" })).toBeInTheDocument();
    });
});
