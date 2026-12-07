import { TransactionJson, TransactionTypeEnum } from "../../model/PersofiModels";
import { TransactionFilters, filterTransactions } from "./transactionFilters";

// R1-18: the list keeps the server's order (date desc, id desc) and filters by status.

const tx = (id: number, date: string, overrides: Partial<TransactionJson> = {}) =>
    ({
        id,
        date: `${date}T00:00:00.000Z` as unknown as Date,
        type: TransactionTypeEnum.EXPENSE,
        notes: "",
        processed: false,
        items: [],
        payAccountId: 1,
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

const noFilters: TransactionFilters = {
    searchTerm: "",
    type: null,
    status: "all",
    startDate: null,
    endDate: null,
};

// As the server sends them: newest first, and on the same day the later id first.
const serverOrder = [
    tx(7, "2031-03-12", { processed: true }),
    tx(9, "2031-03-10"),
    tx(4, "2031-03-10", { processed: true }),
    tx(2, "2031-01-05", { notes: "Old draft" }),
];
const ids = (list: TransactionJson[]) => list.map((t) => t.id);

describe("filterTransactions", () => {
    it("keeps the server's order and never re-sorts", () => {
        expect(ids(filterTransactions(serverOrder, noFilters).shown)).toEqual([7, 9, 4, 2]);
        // Whatever order it gets, it keeps.
        const reversed = [...serverOrder].reverse();
        expect(ids(filterTransactions(reversed, noFilters).shown)).toEqual([2, 4, 9, 7]);
    });

    it("filters by status", () => {
        const drafts = filterTransactions(serverOrder, { ...noFilters, status: "draft" });
        expect(ids(drafts.shown)).toEqual([9, 2]);
        const processed = filterTransactions(serverOrder, { ...noFilters, status: "processed" });
        expect(ids(processed.shown)).toEqual([7, 4]);
    });

    it("leaves out starting balances", () => {
        const list = [
            ...serverOrder,
            tx(1, "2031-01-01", { type: TransactionTypeEnum.INIT_BALANCE }),
        ];
        expect(ids(filterTransactions(list, noFilters).shown)).toEqual([7, 9, 4, 2]);
    });

    it("counts the drafts the dates hide, and only those that match the other filters", () => {
        const fromMarch = { ...noFilters, startDate: new Date(2031, 2, 1) };
        expect(filterTransactions(serverOrder, fromMarch)).toEqual({
            shown: serverOrder.slice(0, 3),
            hiddenDrafts: 1,
        });
        // The hidden draft doesn't match the search, so it isn't counted.
        expect(
            filterTransactions(serverOrder, { ...fromMarch, searchTerm: "groceries" }).hiddenDrafts,
        ).toBe(0);
        // Processed transactions outside the dates (7 and 4) aren't counted; draft 9 is.
        const toFeb = { ...noFilters, endDate: new Date(2031, 1, 28) };
        expect(filterTransactions(serverOrder, toFeb)).toEqual({
            shown: [serverOrder[3]],
            hiddenDrafts: 1,
        });
        const fromApril = { ...noFilters, startDate: new Date(2031, 3, 1) };
        expect(filterTransactions(serverOrder, fromApril).hiddenDrafts).toBe(2);
    });
});
