import {
    QuickExpenseInput,
    amountsOf,
    buildQuickExpense,
    formatCents,
    parseMoney,
    todayLocal,
    validateQuickExpense,
} from "./quickExpense";

const input = (overrides: Partial<QuickExpenseInput> = {}): QuickExpenseInput => ({
    date: "2026-12-05",
    payAccountId: 2,
    total: "21.50",
    tax: "",
    storeId: null,
    personId: null,
    notes: "",
    ...overrides,
});

describe("parseMoney", () => {
    it.each([
        ["12", 1200],
        ["12.3", 1230],
        ["12.34", 1234],
        ["0.1", 10],
        ["  7.05 ", 705],
        ["19,99", 1999],
        ["99999999.99", 9_999_999_999],
    ])("reads %p as %p cents", (text, cents) => {
        expect(parseMoney(text)).toEqual({ cents });
    });

    it("treats blank as no value", () => {
        expect(parseMoney("   ")).toBeNull();
    });

    it.each([
        ["1.234", "Use at most 2 decimal places"],
        ["-5", "Enter an amount like 12.34"],
        ["12a", "Enter an amount like 12.34"],
        ["1e3", "Enter an amount like 12.34"],
        ["100000000.00", "Amount is too large"],
    ])("rejects %p", (text, error) => {
        expect(parseMoney(text)).toEqual({ error });
    });

    it("adds 0.1 and 0.2 without float drift", () => {
        const a = parseMoney("0.1") as { cents: number };
        const b = parseMoney("0.2") as { cents: number };
        expect(formatCents(a.cents + b.cents)).toBe("0.30");
    });
});

describe("validateQuickExpense", () => {
    it("accepts the three required fields alone", () => {
        expect(validateQuickExpense(input())).toEqual({});
    });

    it("requires date, pay account and total", () => {
        expect(validateQuickExpense(input({ date: "", payAccountId: null, total: "" }))).toEqual({
            date: "Enter a date",
            payAccountId: "Choose the account you paid with",
            total: "Enter the total",
        });
    });

    it("rejects a zero total", () => {
        expect(validateQuickExpense(input({ total: "0.00" })).total).toBe(
            "Total must be more than 0",
        );
    });

    it.each([
        ["21.50", "Tax must be less than the total"],
        ["30", "Tax must be less than the total"],
        ["1.234", "Use at most 2 decimal places"],
        ["-1", "Enter an amount like 12.34"],
    ])("rejects tax %p on a 21.50 total", (tax, error) => {
        expect(validateQuickExpense(input({ tax })).tax).toBe(error);
    });

    it("accepts tax from 0 up to one cent below the total", () => {
        expect(validateQuickExpense(input({ tax: "0" }))).toEqual({});
        expect(validateQuickExpense(input({ tax: "21.49" }))).toEqual({});
    });
});

describe("amountsOf", () => {
    it("derives subtotal as total − tax", () => {
        expect(amountsOf(input({ total: "21.50", tax: "1.75" }))).toEqual({
            totalCents: 2150,
            taxCents: 175,
            subtotalCents: 1975,
        });
    });

    it("has no subtotal while tax is invalid or not below the total", () => {
        expect(amountsOf(input({ tax: "abc" })).subtotalCents).toBeNull();
        expect(amountsOf(input({ tax: "21.50" })).subtotalCents).toBeNull();
    });
});

describe("buildQuickExpense", () => {
    it("sends grandTotal = total, taxTotal = tax, subtotal = total − tax, and no items", () => {
        const tx = buildQuickExpense(
            input({ total: "19.99", tax: "2.60", storeId: 7, notes: " x " }),
        );
        expect(tx).toMatchObject({
            type: "Expense",
            processed: false,
            payAccountId: 2,
            counterpartyAccountId: null,
            storeId: 7,
            personId: null,
            refundOfId: null,
            grandTotal: 19.99,
            taxTotal: 2.6,
            subtotal: 17.39,
            amount: 0,
            notes: "x",
            items: [],
        });
        expect(tx.date.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    });

    it("sends tax 0 when it is left blank", () => {
        expect(buildQuickExpense(input())).toMatchObject({
            grandTotal: 21.5,
            taxTotal: 0,
            subtotal: 21.5,
        });
    });
});

it("gives today's date in local time", () => {
    expect(todayLocal(new Date(2026, 0, 3, 23, 30))).toBe("2026-01-03");
});
