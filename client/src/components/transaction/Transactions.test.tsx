import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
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
/** How the server answers a write; null for the default success. */
let writeFailure: { status: number; body: unknown } | null;
/** When set, a process request waits for it before answering. */
let processGate: Promise<void> | null;
/** Answers the process request of one draft instead of the default success. */
let processReply: Record<number, () => Response>;
/** The Idempotency-Key of each process request, as [draft id, key]. */
let processKeys: [number, string | null][];
/** The draft each process request says the user saw. */
let processExpected: TransactionJson[];

const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    list = defaultList;
    requests = [];
    writeFailure = null;
    processGate = null;
    processReply = {};
    processKeys = [];
    processExpected = [];
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const path = String(input).replace(/^.*?\/api\//, "/api/");
        const method = init?.method ?? "GET";
        requests.push(`${method} ${path}`);
        if (method !== "GET" && writeFailure) {
            return new Response(JSON.stringify(writeFailure.body), {
                status: writeFailure.status,
                headers: { "Content-Type": "application/json" },
            });
        }
        if (method === "DELETE") return new Response(null, { status: 204 });
        const processing = /^\/api\/transactions\/(\d+)\/process$/.exec(path);
        if (processing) {
            const id = Number(processing[1]);
            processKeys.push([id, new Headers(init?.headers).get("Idempotency-Key")]);
            processExpected.push(JSON.parse(String(init?.body)).expected);
            if (processGate) await processGate;
            if (processReply[id]) return processReply[id]();
            const found = list.find((t) => t.id === Number(processing[1]))!;
            return json({ ...found, processed: true });
        }
        const detail = /^\/api\/transactions\/(\d+)$/.exec(path);
        if (detail) return json(list.find((t) => t.id === Number(detail[1])));
        return json(path === "/api/transactions" ? list : []);
    });
});
afterEach(() => jest.restoreAllMocks());

const Location = () => {
    const { pathname, search } = useLocation();
    return <div data-testid="location">{pathname + search}</div>;
};

function renderList(entry: string | { pathname: string; state: unknown } = "/transactions") {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[entry]}>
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

            userEvent.click(within(rowOf(9)).getByRole("button", { name: "delete" }));
            expect(
                await screen.findByRole("dialog", { name: "Delete draft #9?" }),
            ).toBeInTheDocument();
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

describe("list actions without the classic dialogs (R1-20)", () => {
    const deleteDialog = (id: number) =>
        screen.findByRole("dialog", { name: `Delete draft #${id}?` });

    it(
        "offers delete on drafts only, and no classic edit",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            expect(within(rowOf(9)).getByRole("button", { name: "delete" })).toBeInTheDocument();
            expect(
                within(rowOf(7)).queryByRole("button", { name: "delete" }),
            ).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "edit" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: /classic/ })).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "deletes a draft after asking, takes it off the list and says so",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            userEvent.click(within(rowOf(9)).getByRole("button", { name: "delete" }));
            const dialog = await deleteDialog(9);
            userEvent.click(within(dialog).getByRole("button", { name: "Delete draft" }));

            expect(await screen.findByRole("alert", { name: "Deleted" })).toHaveTextContent(
                "Draft #9 deleted.",
            );
            expect(requests).toContain("DELETE /api/transactions/9");
            await waitFor(() => expect(shownIds()).toEqual([7, 4]));
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "keeps the draft and says why when the delete fails",
        async () => {
            writeFailure = {
                status: 409,
                body: {
                    code: "TRANSACTION_PROCESSED",
                    message: "Transaction is processed. Cannot be deleted.",
                },
            };
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            userEvent.click(within(rowOf(9)).getByRole("button", { name: "delete" }));
            const dialog = await deleteDialog(9);
            userEvent.click(within(dialog).getByRole("button", { name: "Delete draft" }));

            expect(
                await within(dialog).findByRole("alert", { name: "Delete failed" }),
            ).toHaveTextContent("Transaction is processed. Cannot be deleted.");
            // The dialog stays open with the reason; closing it shows the draft still listed.
            userEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            expect(shownIds()).toEqual([7, 9, 4]);
            expect(screen.queryByRole("alert", { name: "Deleted" })).not.toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "sends nothing when the user keeps the draft",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            userEvent.click(within(rowOf(9)).getByRole("button", { name: "delete" }));
            userEvent.click(within(await deleteDialog(9)).getByRole("button", { name: "Keep it" }));
            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            expect(requests.filter((r) => r.startsWith("DELETE"))).toEqual([]);
            expect(shownIds()).toEqual([7, 9, 4]);
        },
        SLOW,
    );

    it(
        "names a draft deleted on its own page",
        async () => {
            renderList({ pathname: "/transactions", state: { deleted: 12 } });
            expect(await screen.findByRole("alert", { name: "Deleted" })).toHaveTextContent(
                "Draft #12 deleted.",
            );
        },
        SLOW,
    );

    it(
        "refunds a processed expense in the workspace",
        async () => {
            renderList();
            await screen.findByRole("button", { name: "Open transaction 7" });
            userEvent.click(within(rowOf(7)).getByRole("button", { name: "refund" }));
            expect(location()).toHaveTextContent("/transactions/new?type=Refund&refundOf=7");
        },
        SLOW,
    );

    it(
        "says why processing from the list failed",
        async () => {
            writeFailure = {
                status: 409,
                body: {
                    code: "BACKDATED_TRANSACTION",
                    message: "The date is before the latest balance.",
                },
            };
            renderList();
            await screen.findByRole("button", { name: "Open transaction 9" });
            userEvent.click(within(rowOf(9)).getByRole("button", { name: "process" }));
            expect(await screen.findByRole("alert", { name: "Process failed" })).toHaveTextContent(
                "Transaction #9 was not processed: The date is before the latest balance.",
            );
            expect(within(rowOf(9)).getByText("Draft")).toBeInTheDocument();
        },
        SLOW,
    );

    it(
        "shows which draft is processing and blocks the other process buttons until it finishes",
        async () => {
            list = [...defaultList, tx(11, `${NEXT}-03-11`)];
            const warn = jest.spyOn(console, "warn");
            let release!: () => void;
            processGate = new Promise((resolve) => (release = resolve));
            renderList();
            await screen.findByRole("button", { name: "Open transaction 11" });
            requests = [];

            userEvent.click(within(rowOf(9)).getByRole("button", { name: "process" }));
            await waitFor(() =>
                expect(within(rowOf(9)).getByText("Processing…")).toBeInTheDocument(),
            );
            await waitFor(() => expect(requests).toEqual(["POST /api/transactions/9/process"]));
            expect(screen.getByRole("alert", { name: "Processing" })).toHaveTextContent(
                "Processing transaction #9… Other drafts can be processed when it finishes.",
            );
            // Both process buttons are disabled; clicking the other draft's sends nothing.
            const other = within(rowOf(11)).getByRole("button", { name: "process" });
            expect(other).toBeDisabled();
            expect(within(rowOf(9)).getByRole("button", { name: "process" })).toBeDisabled();
            expect(within(rowOf(9)).getByRole("button", { name: "delete" })).toBeDisabled();
            fireEvent.click(other);
            fireEvent.click(within(rowOf(9)).getByRole("button", { name: "process" }));
            expect(requests).toEqual(["POST /api/transactions/9/process"]);
            expect(within(rowOf(11)).getByText("Draft")).toBeInTheDocument();
            // The disabled button still says why on hover. Like a browser, userEvent sends a
            // disabled button no pointer events, so the pointer lands on what wraps it.
            // MUI labels the wrapper with the tooltip's text.
            const wrapper = within(rowOf(11)).getByLabelText("Wait: transaction #9 is processing");
            expect(wrapper).toContainElement(other);
            userEvent.hover(wrapper);
            // (Row 9's own tooltip may still be open from the click.)
            expect(await screen.findByText("Wait: transaction #9 is processing")).toBeVisible();
            userEvent.unhover(wrapper);
            // MUI warns when a disabled button is a tooltip's direct child.
            expect(
                warn.mock.calls.filter((call) => String(call[0]).includes("disabled `button`")),
            ).toEqual([]);

            // When it finishes, the other draft can be processed.
            release();
            await waitFor(() =>
                expect(within(rowOf(9)).getByText("Processed")).toBeInTheDocument(),
            );
            expect(screen.queryByRole("alert", { name: "Processing" })).not.toBeInTheDocument();
            await waitFor(() =>
                expect(within(rowOf(11)).getByRole("button", { name: "process" })).toBeEnabled(),
            );
            processGate = null;
            userEvent.click(within(rowOf(11)).getByRole("button", { name: "process" }));
            await waitFor(() =>
                expect(within(rowOf(11)).getByText("Processed")).toBeInTheDocument(),
            );
            expect(requests).toEqual([
                "POST /api/transactions/9/process",
                "POST /api/transactions/11/process",
            ]);
        },
        SLOW,
    );
});

describe("process all drafts (R1-22)", () => {
    const openBatch = async (count: number) => {
        userEvent.click(
            await screen.findByRole("button", { name: `Process all drafts (${count})` }),
        );
        return screen.findByRole("dialog");
    };
    const confirm = (dialog: HTMLElement) =>
        within(dialog).getByRole("button", { name: "Process all" });
    const processed = () => processKeys.map(([id]) => id);
    // Entered out of order: 5 and 3 share a day, and all are hidden by the default dates.
    const drafts = () => [
        tx(8, `${NEXT}-01-01`),
        tx(3, `${LAST}-02-12`),
        tx(5, `${LAST}-02-12`),
        tx(6, `${LAST}-02-05`),
    ];

    it(
        "processes hidden drafts oldest first, the lower id first on a day, and leaves out future ones",
        async () => {
            list = drafts();
            renderList();
            const dialog = await openBatch(3);
            expect(within(dialog).getByRole("alert", { name: "Future drafts" })).toHaveTextContent(
                "1 draft dated after today is left out.",
            );
            const rows = within(dialog).getAllByRole("row").slice(1);
            expect(rows.map((r) => r.textContent)).toEqual([
                `${LAST}-02-05#6 Transaction 6-1.00`,
                `${LAST}-02-12#3 Transaction 3-1.00`,
                `${LAST}-02-12#5 Transaction 5-1.00`,
            ]);
            expect(processed()).toEqual([]);

            userEvent.click(confirm(dialog));
            expect(
                await screen.findByRole("alert", { name: "Drafts processed" }),
            ).toHaveTextContent("3 drafts processed.");
            expect(processed()).toEqual([6, 3, 5]);
            // Each request carries the draft as the dialog showed it, for the server to compare.
            expect(processExpected).toEqual([drafts()[3], drafts()[1], drafts()[2]]);
            // One key per draft.
            const keys = processKeys.map(([, key]) => key);
            expect(keys.every(Boolean)).toBe(true);
            expect(new Set(keys).size).toBe(3);
            await waitFor(() =>
                expect(
                    screen.queryByRole("button", { name: /^Process all drafts/ }),
                ).not.toBeInTheDocument(),
            );
        },
        SLOW,
    );

    it(
        "stops at the first failure, names the draft and links to it",
        async () => {
            list = drafts();
            processReply[3] = () =>
                new Response(
                    JSON.stringify({ code: "BACKDATED_TRANSACTION", message: "Too old." }),
                    {
                        status: 409,
                    },
                );
            renderList();
            userEvent.click(confirm(await openBatch(3)));

            const alert = await screen.findByRole("alert", { name: "Batch stopped" });
            expect(alert).toHaveTextContent("1 of 3 drafts processed. Stopped at #3: Too old.");
            expect(processed()).toEqual([6, 3]);
            userEvent.click(within(alert).getByRole("link", { name: "Open #3" }));
            expect(location()).toHaveTextContent("/transactions/3");
        },
        SLOW,
    );

    it(
        "reuses the draft's key after a lost answer, and refetches what is stored",
        async () => {
            list = [tx(6, `${LAST}-02-05`)];
            processReply[6] = () => {
                throw new TypeError("Failed to fetch");
            };
            renderList();
            const dialog = await openBatch(1);
            requests = [];
            userEvent.click(confirm(dialog));
            expect(await screen.findByRole("alert", { name: "Batch stopped" })).toHaveTextContent(
                "Stopped at #6: The server didn't answer.",
            );
            await waitFor(() => expect(requests).toContain("GET /api/transactions"));

            processReply = {};
            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            userEvent.click(confirm(await openBatch(1)));
            await screen.findByRole("alert", { name: "Drafts processed" });
            expect(processKeys).toHaveLength(2);
            expect(processKeys[0][1]).toBeTruthy();
            expect(processKeys[1]).toEqual(processKeys[0]);
        },
        SLOW,
    );

    it(
        "counts a draft whose answer was lost after the server processed it, and goes on",
        async () => {
            list = drafts();
            processReply[6] = () => {
                // The server committed; the answer never arrives.
                list = list.map((t) => (t.id === 6 ? { ...t, processed: true } : t));
                throw new TypeError("Failed to fetch");
            };
            renderList();
            userEvent.click(confirm(await openBatch(3)));
            expect(
                await screen.findByRole("alert", { name: "Drafts processed" }),
            ).toHaveTextContent("3 drafts processed.");
            expect(processed()).toEqual([6, 3, 5]);
            // The list knows #6 is processed too: no draft is left to process.
            await waitFor(() =>
                expect(
                    screen.queryByRole("button", { name: /^Process all drafts/ }),
                ).not.toBeInTheDocument(),
            );
        },
        SLOW,
    );

    it(
        "fails at once when offline, says the outcome isn't known, and sends nothing on reconnect",
        async () => {
            list = drafts();
            renderList();
            const dialog = await openBatch(3);
            const online = global.fetch;
            try {
                act(() => onlineManager.setOnline(false));
                let attempts = 0;
                global.fetch = jest.fn(async () => {
                    attempts++;
                    throw new TypeError("Failed to fetch");
                });
                userEvent.click(confirm(dialog));
                expect(
                    await screen.findByRole("alert", { name: "Batch stopped" }),
                ).toHaveTextContent(
                    /^0 of 3 drafts processed\. Stopped at #6: .*Draft #6 isn't counted, but it may have been processed\./,
                );
                expect(attempts).toBe(2); // The process request, then the check.
                await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            } finally {
                global.fetch = online;
                requests = [];
                act(() => onlineManager.setOnline(true));
            }
            await waitFor(() => expect(requests).toContain("GET /api/transactions"));
            expect(requests.filter((r) => r.startsWith("POST"))).toEqual([]);
        },
        SLOW,
    );

    it(
        "starts one run on a double click, shows progress and can't be closed meanwhile",
        async () => {
            list = drafts();
            let release!: () => void;
            processGate = new Promise((resolve) => (release = resolve));
            renderList();
            const dialog = await openBatch(3);
            const button = confirm(dialog);
            // Same tick: React hasn't re-rendered the button as disabled yet.
            act(() => {
                button.click();
                button.click();
            });
            expect(
                await within(dialog).findByRole("alert", { name: "Batch progress" }),
            ).toHaveTextContent("Processing 1 of 3: draft #6…");
            expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
            fireEvent.keyDown(dialog, { key: "Escape" });
            expect(dialog).toBeInTheDocument();

            release();
            await screen.findByRole("alert", { name: "Drafts processed" });
            expect(processed()).toEqual([6, 3, 5]);
        },
        SLOW,
    );

    it(
        "sends nothing when cancelled",
        async () => {
            list = drafts();
            renderList();
            const dialog = await openBatch(3);
            userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
            expect(processed()).toEqual([]);
        },
        SLOW,
    );
});
