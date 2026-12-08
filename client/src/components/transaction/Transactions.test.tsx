import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Transactions } from "./Transactions";
import { TransactionJson, TransactionTypeEnum } from "../../model/PersofiModels";

// R1-18: the transactions list shows the server's order, a Draft/Processed chip, a status
// filter, and opens a row when it is clicked.

const year = new Date().getFullYear();
// Next year is always inside the default "from the first of this month" filter; last year never is.
const NEXT = year + 1;
const LAST = year - 1;

const tx = (id: number, date: string, overrides: Partial<TransactionJson> = {}) =>
    ({
        id,
        date: `${date}T00:00:00.000Z` as unknown as Date,
        type: TransactionTypeEnum.EXPENSE,
        notes: `Transaction ${id}`,
        processed: false,
        items: [],
        payAccountId: null,
        counterpartyAccountId: null,
        storeId: null,
        personId: null,
        refundOfId: null,
        subtotal: 1,
        taxTotal: 0,
        grandTotal: 1,
        amount: 0,
        ...overrides,
    }) as TransactionJson;

// The server's order (date desc, id desc). Sorting by date ascending would put 4 first.
const defaultList = [
    tx(7, `${NEXT}-03-12`, { processed: true }),
    tx(9, `${NEXT}-03-10`),
    tx(4, `${NEXT}-03-10`, { processed: true }),
    tx(2, `${LAST}-06-01`),
];
/** What the server returns this test. */
let list: TransactionJson[];
/** Every request, as "METHOD path". */
let requests: string[];

const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    list = defaultList;
    requests = [];
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        requests.push(`${init?.method ?? "GET"} ${path}`);
        const processing = /^\/api\/transactions\/(\d+)\/process$/.exec(path);
        if (processing) {
            const found = list.find((t) => t.id === Number(processing[1]))!;
            return json({ ...found, processed: true });
        }
        return json(path === "/api/transactions" ? list : []);
    });
});
afterEach(() => jest.restoreAllMocks());

const Location = () => <div data-testid="location">{useLocation().pathname}</div>;

function renderList() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={["/transactions"]}>
                <Routes>
                    <Route path="/transactions" element={<Transactions />} />
                    <Route path="/transactions/:id" element={<p>Workspace</p>} />
                </Routes>
                <Location />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

/** Ids of the listed transactions, top to bottom. */
const shownIds = () =>
    screen
        .getAllByRole("button", { name: /^Open transaction \d+$/ })
        .map((b) => Number(b.getAttribute("aria-label")!.replace("Open transaction ", "")));

/** The table row of transaction `id`. */
const rowOf = (id: number) =>
    screen
        .getAllByRole("row")
        .find((row) => within(row).queryByRole("button", { name: `Open transaction ${id}` }))!;

const location = () => screen.getByTestId("location");
const SLOW = 20000;

describe("transactions list (R1-18)", () => {
    it(
        "keeps the server's order and marks each row Draft or Processed",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 7" });
            expect(shownIds()).toEqual([7, 9, 4]);
            expect(within(rowOf(7)).getByText("Processed")).toBeInTheDocument();
            expect(within(rowOf(9)).getByText("Draft")).toBeInTheDocument();
            expect(within(rowOf(4)).getByText("Processed")).toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "filters to drafts or processed with the Status filter",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 7" });

            userEvent.click(screen.getByRole("combobox", { name: "Status" }));
            userEvent.click(await screen.findByRole("option", { name: "Drafts" }));
            await waitFor(() => expect(shownIds()).toEqual([9]));

            userEvent.click(screen.getByRole("combobox", { name: "Status" }));
            userEvent.click(await screen.findByRole("option", { name: "Processed" }));
            await waitFor(() => expect(shownIds()).toEqual([7, 4]));
        },
        SLOW,
    );

    it(
        "says how many drafts the dates hide, and shows them on request",
        async () => {
            renderList();
            const hint = await screen.findByRole("alert", { name: "Drafts outside the dates" });
            expect(hint).toHaveTextContent("1 more draft is outside the selected dates.");

            userEvent.click(within(hint).getByRole("button", { name: "Show all dates" }));
            await waitFor(() => expect(shownIds()).toEqual([7, 9, 4, 2]));
            expect(
                screen.queryByRole("alert", { name: "Drafts outside the dates" }),
            ).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "opens a draft in the workspace when its row is clicked",
        async () => {
            renderList();
            userEvent.click(await screen.findByText("Transaction 9"));
            expect(location()).toHaveTextContent("/transactions/9");
            expect(screen.getByText("Workspace")).toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "doesn't open the row when its own buttons are used",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });

            userEvent.click(screen.getByRole("button", { name: "Show items of transaction 9" }));
            expect(
                await screen.findByRole("button", { name: "Hide items of transaction 9" }),
            ).toBeInTheDocument();
            expect(location()).toHaveTextContent(/^\/transactions$/);

            userEvent.click(within(rowOf(9)).getByRole("button", { name: "edit" }));
            expect(location()).toHaveTextContent(/^\/transactions$/);
        },
        SLOW,
    );

    it(
        "still shows the matches when a filter shrinks the list from a later page (review fix)",
        async () => {
            // Twelve processed transactions and one draft, at the top: 10 rows a page.
            list = [
                tx(100, `${NEXT}-05-01`),
                ...Array.from({ length: 12 }, (_, i) =>
                    tx(80 - i, `${NEXT}-04-01`, { processed: true }),
                ),
            ];
            renderList();
            await screen.findByRole("button", { name: "Open transaction 100" });
            userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
            await waitFor(() => expect(shownIds()).toEqual([71, 70, 69]));

            userEvent.click(screen.getByRole("combobox", { name: "Status" }));
            userEvent.click(await screen.findByRole("option", { name: "Drafts" }));
            await waitFor(() => expect(shownIds()).toEqual([100]));

            // Back to everything: the first page, not an old page number coming back.
            userEvent.click(screen.getByRole("combobox", { name: "Status" }));
            userEvent.click(await screen.findByRole("option", { name: "All" }));
            await waitFor(() => expect(shownIds()).toHaveLength(10));
            expect(shownIds()[0]).toBe(100);
        },
        SLOW,
    );

    it(
        "processing from the list updates the row from the server's answer, without reloading the list (R1-19)",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            requests = [];

            userEvent.click(within(rowOf(9)).getByRole("button", { name: "process" }));
            await waitFor(() =>
                expect(within(rowOf(9)).getByText("Processed")).toBeInTheDocument(),
            );
            expect(requests).toEqual(["POST /api/transactions/9/process"]);
        },
        SLOW,
    );
});
