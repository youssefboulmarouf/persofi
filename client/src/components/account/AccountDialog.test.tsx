import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AccountDialog } from "./AccountDialog";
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

const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    calls = [];
    answerDelete = () => ({ ok: true, status: 204 }) as Response;
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const method = init?.method ?? "GET";
        const path = String(input).replace(/^.*\/api/, "");
        calls.push([method, path, init?.body ? JSON.parse(String(init.body)) : null]);
        return method === "DELETE" ? answerDelete() : json({});
    });
});
afterEach(() => jest.restoreAllMocks());

function openDelete() {
    const client = new QueryClient();
    ["accounts", "balances", "transactions"].forEach((key) => client.setQueryData([key], []));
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

it("deactivates an account that has transactions", async () => {
    answerDelete = () => json({ code: "ACCOUNT_IN_USE", message: "Has transactions." }, 409);
    const { close } = openDelete();
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([
        ["DELETE", "/accounts/7", null],
        ["PUT", "/accounts/7", { ...account, active: false }],
    ]);
});

it("says why when it can't be deleted, and stays open", async () => {
    answerDelete = () =>
        json({ code: "ACCOUNT_HAS_RECURRING_PAYMENTS", message: "Used by a payment." }, 409);
    const { close } = openDelete();
    expect(await screen.findByRole("alert")).toHaveTextContent("Used by a payment.");
    expect(close).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
});
