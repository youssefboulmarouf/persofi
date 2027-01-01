import { FC, useState } from "react";
import {
    fireEvent,
    render,
    screen,
    waitFor,
    waitForElementToBeRemoved,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AccountDialog } from "./AccountDialog";
import { recurringKeys } from "../../hooks/transactionCache";
import { AccountTypeEnum, CurrencyEnum, ModalTypeEnum } from "../../model/PersofiModels";

const account = {
    id: 7,
    name: "Savings",
    accountType: AccountTypeEnum.SAVING,
    currency: CurrencyEnum.CAD,
    active: true,
};
let calls: [string, string, any][];
let answerDelete: () => Response;
let answerPut: () => Response;

const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    calls = [];
    answerDelete = () => ({ ok: true, status: 204 }) as Response;
    answerPut = () => json({});
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const method = init?.method ?? "GET";
        const path = String(input).replace(/^.*\/api/, "");
        calls.push([method, path, init?.body ? JSON.parse(String(init.body)) : null]);
        if (method === "DELETE") return answerDelete();
        return method === "PUT" ? answerPut() : json({});
    });
});
afterEach(() => jest.restoreAllMocks());

function openDelete() {
    const client = new QueryClient();
    ["accounts", "balances", "transactions"].forEach((key) => client.setQueryData([key], []));
    client.setQueryData(recurringKeys.allDue, []);
    const close = jest.fn();
    render(
        <QueryClientProvider client={client}>
            <AccountDialog
                selectedAccount={account}
                dialogType={ModalTypeEnum.DELETE}
                openDialog
                closeDialog={close}
            />
        </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Delete Account/i }));
    return { client, close };
}

it("deletes the account in one request and refreshes what went with it", async () => {
    const { client, close } = openDelete();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([["DELETE", "/accounts/7", null]]);
    ["accounts", "balances", "transactions"].forEach((key) =>
        expect(client.getQueryState([key])?.isInvalidated).toBe(true),
    );
});

it("deactivates an account that has transactions, sending none of its values", async () => {
    answerDelete = () => json({ code: "ACCOUNT_IN_USE", message: "Has transactions." }, 409);
    const { client, close } = openDelete();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([
        ["DELETE", "/accounts/7", null],
        ["PUT", "/accounts/7/deactivate", null],
    ]);
    [["accounts"], recurringKeys.allDue].forEach((key) =>
        expect(client.getQueryState(key)?.isInvalidated).toBe(true),
    );
});

it.each([
    [
        "a recurring payment was added since",
        409,
        { code: "ACCOUNT_HAS_RECURRING_PAYMENTS", message: "Used by a payment." },
        "Used by a payment.",
    ],
    ["the server broke", 500, { message: "Internals" }, "The account couldn't be deactivated."],
])(
    "says when it can't be deactivated because %s, and stays open",
    async (_why, status, body, text) => {
        answerDelete = () => json({ code: "ACCOUNT_IN_USE", message: "Has transactions." }, 409);
        answerPut = () => json(body, status);
        const { close } = openDelete();
        expect(await screen.findByRole("alert")).toHaveTextContent(text);
        expect(close).not.toHaveBeenCalled();
        expect(calls).toHaveLength(2);
    },
);

it("says why when it can't be deleted, and stays open", async () => {
    answerDelete = () =>
        json({ code: "ACCOUNT_HAS_RECURRING_PAYMENTS", message: "Used by a payment." }, 409);
    const { close } = openDelete();
    expect(await screen.findByRole("alert")).toHaveTextContent("Used by a payment.");
    expect(close).not.toHaveBeenCalled();
    expect(calls).toEqual([["DELETE", "/accounts/7", null]]);
});

describe("reopening for the same account", () => {
    const blank = { ...account, id: 0, name: "", accountType: AccountTypeEnum.CASH };

    // Like the accounts page: the dialog stays mounted, with the same account and type.
    const Page: FC<{ type: ModalTypeEnum; selected: typeof account }> = ({ type, selected }) => {
        const [open, setOpen] = useState(true);
        const [renders, setRenders] = useState(0);
        return (
            <>
                <button onClick={() => setOpen(true)}>Open</button>
                <button onClick={() => setRenders(renders + 1)}>Renders: {renders}</button>
                <AccountDialog
                    selectedAccount={selected}
                    dialogType={type}
                    openDialog={open}
                    closeDialog={() => setOpen(false)}
                />
            </>
        );
    };
    const show = (type: ModalTypeEnum, selected = account) =>
        render(
            <QueryClientProvider client={new QueryClient()}>
                <Page type={type} selected={selected} />
            </QueryClientProvider>,
        );

    const action = (type: ModalTypeEnum) => screen.getByRole("button", { name: `${type} Account` });
    const typeField = () => screen.getByPlaceholderText("Account Type");
    const currencyField = () => screen.getByPlaceholderText("Account Currency");
    const choose = (field: HTMLElement, option: string) => {
        fireEvent.mouseDown(field);
        fireEvent.click(screen.getByRole("option", { name: option }));
    };
    const cancelAndReopen = async () => {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitForElementToBeRemoved(() => screen.queryByRole("dialog"));
        fireEvent.click(screen.getByText("Open"));
    };
    const expectFields = (expected: typeof account) => {
        expect(screen.getAllByRole("textbox")[0]).toHaveValue(expected.name);
        expect(typeField()).toHaveValue(expected.accountType);
        expect(currencyField()).toHaveValue(expected.currency);
        expect(screen.getByRole("switch")).toHaveProperty("checked", expected.active);
    };
    const editEverything = () => {
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Edited" } });
        choose(typeField(), AccountTypeEnum.DEBIT);
        choose(currencyField(), CurrencyEnum.USD);
        fireEvent.click(screen.getByRole("switch"));
    };
    const edited = {
        name: "Edited",
        accountType: AccountTypeEnum.DEBIT,
        currency: CurrencyEnum.USD,
        active: false,
    };

    it("can still delete it", async () => {
        show(ModalTypeEnum.DELETE);
        expectFields(account);
        expect(action(ModalTypeEnum.DELETE)).toBeEnabled();
        await cancelAndReopen();
        expectFields(account);
        expect(action(ModalTypeEnum.DELETE)).toBeEnabled();
        expect(calls).toEqual([]);

        fireEvent.click(action(ModalTypeEnum.DELETE));
        await waitForElementToBeRemoved(() => screen.queryByRole("dialog"));
        expect(calls).toEqual([["DELETE", "/accounts/7", null]]);
    });

    it("shows the saved values again after cancelled edits", async () => {
        const inactive = { ...account, active: false };
        show(ModalTypeEnum.UPDATE, inactive);
        editEverything();
        expectFields({ ...inactive, ...edited, active: true });
        await cancelAndReopen();
        expectFields(inactive);
        expect(action(ModalTypeEnum.UPDATE)).toBeEnabled();
        expect(calls).toEqual([]);
    });

    it("clears the last failure", async () => {
        answerDelete = () =>
            json({ code: "ACCOUNT_HAS_RECURRING_PAYMENTS", message: "Used by a payment." }, 409);
        show(ModalTypeEnum.DELETE);
        fireEvent.click(action(ModalTypeEnum.DELETE));
        expect(await screen.findByRole("alert")).toHaveTextContent("Used by a payment.");
        await cancelAndReopen();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(action(ModalTypeEnum.DELETE)).toBeEnabled();
        expect(calls).toHaveLength(1);
    });

    it("starts a new account from its defaults again", async () => {
        show(ModalTypeEnum.ADD, blank);
        expectFields(blank);
        editEverything();
        fireEvent.change(screen.getAllByRole("textbox")[1], { target: { value: "250" } });
        await cancelAndReopen();
        expectFields(blank);
        expect(screen.getAllByRole("textbox")[1]).toHaveValue("0");
        expect(calls).toEqual([]);
    });

    it("keeps unsaved edits when the page renders again", () => {
        show(ModalTypeEnum.UPDATE);
        editEverything();
        fireEvent.click(screen.getByText("Renders: 0"));
        expect(screen.getByText("Renders: 1")).toBeInTheDocument();
        expectFields({ ...account, ...edited });
    });
});

describe("adding an account in the evening", () => {
    beforeEach(() => {
        // 8:30 PM on January 1 in the tests' time zone, already January 2 in UTC.
        jest.useFakeTimers("modern").setSystemTime(new Date("2027-01-02T01:30:00Z"));
    });
    afterEach(() => jest.useRealTimers());

    it("dates the starting balance by the user's day", async () => {
        const close = jest.fn();
        render(
            <QueryClientProvider client={new QueryClient()}>
                <AccountDialog
                    selectedAccount={{ ...account, id: 0, name: "" }}
                    dialogType={ModalTypeEnum.ADD}
                    openDialog
                    closeDialog={close}
                />
            </QueryClientProvider>,
        );
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Savings" } });
        fireEvent.click(screen.getByRole("button", { name: /Add Account/i }));
        await waitFor(() => expect(close).toHaveBeenCalled());

        const posted = calls.find(
            ([method, path]) => method === "POST" && path === "/transactions",
        );
        expect(posted![2]).toMatchObject({
            type: "Init_Balance",
            date: "2027-01-01T00:00:00.000Z",
        });
    });
});
