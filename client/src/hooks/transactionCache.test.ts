import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { TransactionJson, TransactionTypeEnum } from "../model/PersofiModels";
import {
    forgetDeleted,
    listOrder,
    placeInList,
    rememberSaved,
    transactionKeys,
} from "./transactionCache";

// R1-19: after a write, the caches take the server's answer instead of refetching everything.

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

const ids = (list: TransactionJson[] | undefined) => list?.map((t) => t.id);

// In the server's order: date desc, id desc.
const list = [tx(8, "2031-03-12"), tx(9, "2031-03-10"), tx(4, "2031-03-10"), tx(2, "2031-01-05")];

describe("placeInList", () => {
    it("puts a new transaction where the server would", () => {
        expect(ids(placeInList(list, tx(10, "2031-04-01")))).toEqual([10, 8, 9, 4, 2]);
        // Same day: the later id first.
        expect(ids(placeInList(list, tx(10, "2031-03-10")))).toEqual([8, 10, 9, 4, 2]);
        expect(ids(placeInList(list, tx(5, "2031-03-10")))).toEqual([8, 9, 5, 4, 2]);
        expect(ids(placeInList(list, tx(1, "2030-12-31")))).toEqual([8, 9, 4, 2, 1]);
    });

    it("replaces the old copy, moving it when its date changed", () => {
        const edited = tx(4, "2031-03-10", { notes: "edited" });
        const same = placeInList(list, edited)!;
        expect(ids(same)).toEqual([8, 9, 4, 2]);
        expect(same[2]).toBe(edited);

        expect(ids(placeInList(list, tx(2, "2031-03-11")))).toEqual([8, 2, 9, 4]);
    });

    it("leaves a list that was never loaded alone", () => {
        expect(placeInList(undefined, tx(10, "2031-04-01"))).toBeUndefined();
    });

    it("orders like the server", () => {
        const shuffled = [list[2], list[0], list[3], list[1]];
        expect(ids([...shuffled].sort(listOrder))).toEqual([8, 9, 4, 2]);
    });
});

describe("rememberSaved / forgetDeleted", () => {
    let client: QueryClient;
    const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

    beforeEach(() => {
        client = new QueryClient();
        client.setQueryData(transactionKeys.list, list);
        client.setQueryData(transactionKeys.detail(9), list[1]);
        client.setQueryData(transactionKeys.detail(4), list[2]);
        client.setQueryData(transactionKeys.refundable(4), { remaining: 1 });
        client.setQueryData(["balances"], []);
        client.setQueryData(["accounts"], []);
    });
    afterEach(() => client.clear());

    it("a saved draft goes into the list and its own entry, and nothing is refetched", async () => {
        const saved = tx(10, "2031-03-11");
        await rememberSaved(client, saved, false);

        expect(ids(client.getQueryData(transactionKeys.list))).toEqual([8, 10, 9, 4, 2]);
        expect(client.getQueryData(transactionKeys.detail(10))).toEqual(saved);
        for (const key of [
            transactionKeys.list,
            transactionKeys.detail(9),
            transactionKeys.refundable(4),
            ["balances"],
            ["accounts"],
        ]) {
            expect(invalidated(key)).toBe(false);
        }
    });

    it("processing also refetches balances, and nothing else", async () => {
        const processed = { ...list[1], processed: true };
        await rememberSaved(client, processed, true);

        expect(client.getQueryData<TransactionJson[]>(transactionKeys.list)![1]).toEqual(processed);
        expect(client.getQueryData(transactionKeys.detail(9))).toEqual(processed);
        expect(invalidated(["balances"])).toBe(true);
        expect(invalidated(transactionKeys.list)).toBe(false);
        expect(invalidated(transactionKeys.refundable(4))).toBe(false);
        expect(invalidated(["accounts"])).toBe(false);
    });

    it("a processed refund also refetches what is left to refund on its expense", async () => {
        const refund = tx(11, "2031-03-12", {
            type: TransactionTypeEnum.REFUND,
            refundOfId: 4,
            processed: true,
        });
        await rememberSaved(client, refund, true);
        expect(invalidated(transactionKeys.refundable(4))).toBe(true);

        // A refund draft doesn't count against the expense yet.
        client.setQueryData(transactionKeys.refundable(4), { remaining: 1 });
        await rememberSaved(client, { ...refund, id: 12, processed: false }, false);
        expect(invalidated(transactionKeys.refundable(4))).toBe(false);
    });

    it("a deleted draft leaves the list and reads as not found", async () => {
        await forgetDeleted(client, 9);
        expect(ids(client.getQueryData(transactionKeys.list))).toEqual([8, 4, 2]);
        expect(client.getQueryData(transactionKeys.detail(9))).toBeNull();
        expect(invalidated(["balances"])).toBe(false);
    });
});

describe("a GET that started before the write (review fix)", () => {
    /** A GET the test answers when it chooses: still in flight while the write lands. */
    function slowGet<T>() {
        const answers: ((value: T) => void)[] = [];
        const fn = jest.fn(() => new Promise<T>((resolve) => answers.push(resolve)));
        /** Answers every call made so far. */
        const answer = (value: T) => answers.forEach((resolve) => resolve(value));
        return { fn, answer };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    let client: QueryClient;
    beforeEach(() => {
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        client.setQueryData(transactionKeys.list, list);
        client.setQueryData(transactionKeys.detail(9), list[1]);
    });
    afterEach(() => client.clear());

    it("can't put a draft back after it was processed", async () => {
        const listGet = slowGet<TransactionJson[]>();
        const detailGet = slowGet<TransactionJson>();
        void client.prefetchQuery({ queryKey: transactionKeys.list, queryFn: listGet.fn });
        void client.prefetchQuery({ queryKey: transactionKeys.detail(9), queryFn: detailGet.fn });
        expect(listGet.fn).toHaveBeenCalled();
        expect(detailGet.fn).toHaveBeenCalled();

        const processed = { ...list[1], processed: true };
        await rememberSaved(client, processed, true);
        // The older answers arrive after the write.
        listGet.answer(list);
        detailGet.answer(list[1]);
        await settle();

        expect(client.getQueryData<TransactionJson[]>(transactionKeys.list)![1]).toEqual(processed);
        expect(client.getQueryData(transactionKeys.detail(9))).toEqual(processed);
    });

    it("can't bring a deleted draft back", async () => {
        const listGet = slowGet<TransactionJson[]>();
        const detailGet = slowGet<TransactionJson>();
        void client.prefetchQuery({ queryKey: transactionKeys.list, queryFn: listGet.fn });
        void client.prefetchQuery({ queryKey: transactionKeys.detail(9), queryFn: detailGet.fn });

        await forgetDeleted(client, 9);
        listGet.answer(list);
        detailGet.answer(list[1]);
        await settle();

        expect(ids(client.getQueryData(transactionKeys.list))).toEqual([8, 4, 2]);
        expect(client.getQueryData(transactionKeys.detail(9))).toBeNull();
    });

    it("loads the list again when the write lands during its first load", async () => {
        client.removeQueries({ queryKey: transactionKeys.list, exact: true });
        const listGet = slowGet<TransactionJson[]>();
        // The list page: an observer whose first load is in flight.
        const page = new QueryObserver(client, {
            queryKey: transactionKeys.list,
            queryFn: listGet.fn,
        });
        const unsubscribe = page.subscribe(() => undefined);
        expect(listGet.fn).toHaveBeenCalledTimes(1);

        await rememberSaved(client, tx(10, "2031-04-01"), false);
        // The first load was cancelled with nothing to patch, so the list is fetched again.
        expect(listGet.fn).toHaveBeenCalledTimes(2);
        listGet.answer([tx(10, "2031-04-01"), ...list]);
        await settle();

        expect(ids(client.getQueryData(transactionKeys.list))).toEqual([10, 8, 9, 4, 2]);
        expect(page.getCurrentResult().isSuccess).toBe(true);
        unsubscribe();
    });
});
