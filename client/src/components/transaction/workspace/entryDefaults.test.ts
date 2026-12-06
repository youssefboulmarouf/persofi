import { TransactionJson, TransactionTypeEnum } from "../../../model/PersofiModels";
import { rankByRecent, readRemembered, recentIds, remember } from "./entryDefaults";

const KEY = "persofi.quickExpense.lastUsed";

const tx = (id: number, date: string, payAccountId: number | null, storeId: number | null = null) =>
    ({
        id,
        date: `${date}T00:00:00.000Z`,
        type: TransactionTypeEnum.EXPENSE,
        payAccountId,
        storeId,
    }) as unknown as TransactionJson;

describe("remembered defaults", () => {
    beforeEach(() => window.localStorage.clear());
    afterEach(() => jest.restoreAllMocks());

    it("round-trips the last pay account and person", () => {
        remember({ payAccountId: 2, personId: 5 });
        expect(readRemembered()).toEqual({ payAccountId: 2, personId: 5 });
    });

    it("remembers nothing at first", () => {
        expect(readRemembered()).toEqual({ payAccountId: null, personId: null });
    });

    it.each([
        ["not JSON", "{oops"],
        ["JSON null", "null"],
        ["the wrong shape", '{"payAccountId":"2","personId":-1}'],
        ["unsafe numbers", '{"payAccountId":1e300,"personId":1.5}'],
    ])("ignores a stored value that is %s", (_label, raw) => {
        window.localStorage.setItem(KEY, raw);
        expect(readRemembered()).toEqual({ payAccountId: null, personId: null });
    });

    it("falls back silently when storage throws", () => {
        jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("SecurityError");
        });
        jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("QuotaExceededError");
        });
        expect(() => remember({ payAccountId: 2, personId: null })).not.toThrow();
        expect(readRemembered()).toEqual({ payAccountId: null, personId: null });
    });
});

describe("recentIds", () => {
    const transactions = [
        tx(1, "2026-11-01", 10, 70),
        tx(2, "2026-12-03", 20, null),
        tx(3, "2026-12-03", 30, 71),
        tx(4, "2026-11-20", 10, 70),
        tx(5, "2026-12-04", null, 72),
    ];

    it("lists ids newest first, later id first on the same day, without repeats or nulls", () => {
        expect(recentIds(transactions, (t) => t.payAccountId)).toEqual([30, 20, 10]);
        expect(recentIds(transactions, (t) => t.storeId)).toEqual([72, 71, 70]);
    });

    it("stops at the limit", () => {
        expect(recentIds(transactions, (t) => t.payAccountId, 2)).toEqual([30, 20]);
    });

    it("doesn't reorder the list it is given", () => {
        const copy = [...transactions];
        recentIds(transactions, (t) => t.payAccountId);
        expect(transactions).toEqual(copy);
    });
});

describe("rankByRecent", () => {
    const options = [
        { id: 1, name: "Amex" },
        { id: 2, name: "Chequing" },
        { id: 3, name: "Visa" },
    ];

    it("puts recent options first in recency order, then the rest alphabetically", () => {
        const ranked = rankByRecent(options, [3, 1]);
        expect(ranked.options.map((o) => o.name)).toEqual(["Visa", "Amex", "Chequing"]);
        expect(ranked.options.map(ranked.isRecent)).toEqual([true, true, false]);
    });

    it("skips recent ids that are no longer offered", () => {
        const ranked = rankByRecent(options, [99, 2]);
        expect(ranked.options.map((o) => o.name)).toEqual(["Chequing", "Amex", "Visa"]);
        expect(ranked.isRecent(options[0])).toBe(false);
    });

    it("keeps the given order when nothing is recent", () => {
        expect(rankByRecent(options, []).options).toEqual(options);
    });
});
