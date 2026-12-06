import {
    AccountTypeEnum,
    TransactionJson,
    TransactionTypeEnum,
} from "../../../model/PersofiModels";
import {
    ACCOUNT_SIDES,
    AmountEntryInput,
    buildAmountEntry,
    buildRefund,
    toCents,
    validateAmountEntry,
    validateRefund,
} from "./otherTypes";

const { INCOME, TRANSFER, CREDIT_PAYMENT } = TransactionTypeEnum;
const entry = (fields: Partial<AmountEntryInput> = {}): AmountEntryInput => ({
    date: "2026-12-05",
    fromAccountId: 1,
    toAccountId: 2,
    amount: "100",
    notes: "",
    ...fields,
});

describe("account sides follow the posting matrix (§5)", () => {
    const { DEBIT, CREDIT, CASH, SAVING } = AccountTypeEnum;
    it.each([
        [INCOME, null, [DEBIT, CASH, SAVING]],
        [TRANSFER, [DEBIT, CASH, SAVING], [DEBIT, CASH, SAVING]],
        [CREDIT_PAYMENT, [DEBIT, CASH, SAVING], [CREDIT]],
    ] as const)("%s: from %j, to %j", (type, from, to) => {
        expect(ACCOUNT_SIDES[type].from?.accountTypes ?? null).toEqual(from);
        expect(ACCOUNT_SIDES[type].to.accountTypes).toEqual(to);
    });
});

describe("validateAmountEntry", () => {
    it("accepts a complete entry", () => {
        expect(validateAmountEntry(TRANSFER, entry())).toEqual({});
        expect(validateAmountEntry(INCOME, entry({ fromAccountId: null }))).toEqual({});
    });

    it("names each missing field, per type", () => {
        const blank = entry({ date: "", fromAccountId: null, toAccountId: null, amount: "" });
        expect(validateAmountEntry(TRANSFER, blank)).toEqual({
            date: "Enter a date",
            fromAccountId: "Choose the account it comes from",
            toAccountId: "Choose the account it goes to",
            amount: "Enter the amount",
        });
        expect(validateAmountEntry(INCOME, blank)).toEqual({
            date: "Enter a date",
            toAccountId: "Choose the account it goes into",
            amount: "Enter the amount",
        });
        expect(validateAmountEntry(CREDIT_PAYMENT, blank).toAccountId).toBe(
            "Choose the credit card you paid off",
        );
    });

    it("refuses the same account on both sides of a transfer or payment", () => {
        for (const type of [TRANSFER, CREDIT_PAYMENT] as const) {
            expect(validateAmountEntry(type, entry({ toAccountId: 1 }))).toEqual({
                toAccountId: "Choose a different account from the one it comes from",
            });
        }
    });

    it("needs an amount above 0 with at most 2 decimals", () => {
        expect(validateAmountEntry(INCOME, entry({ amount: "0" })).amount).toBe(
            "Amount must be more than 0",
        );
        expect(validateAmountEntry(INCOME, entry({ amount: "1.005" })).amount).toBe(
            "Use at most 2 decimal places",
        );
    });
});

describe("buildAmountEntry", () => {
    it("puts the amount in `amount` with the expense totals at 0", () => {
        expect(buildAmountEntry(CREDIT_PAYMENT, entry({ amount: "0.1", notes: " card " }))).toEqual(
            {
                id: 0,
                date: new Date("2026-12-05"),
                type: CREDIT_PAYMENT,
                notes: "card",
                processed: false,
                items: [],
                payAccountId: 1,
                counterpartyAccountId: 2,
                storeId: null,
                personId: null,
                refundOfId: null,
                subtotal: 0,
                taxTotal: 0,
                grandTotal: 0,
                amount: 0.1,
            },
        );
    });

    it("sends no pay account for income, whatever the input holds", () => {
        expect(buildAmountEntry(INCOME, entry({ fromAccountId: 9 }))).toMatchObject({
            payAccountId: null,
            counterpartyAccountId: 2,
            amount: 100,
        });
    });

    it("refuses input that didn't pass validation", () => {
        expect(() => buildAmountEntry(TRANSFER, entry({ toAccountId: 1 }))).toThrow();
    });
});

describe("refunds", () => {
    const original = {
        id: 40,
        type: TransactionTypeEnum.EXPENSE,
        processed: true,
        payAccountId: 2,
        storeId: 7,
        personId: 4,
        subtotal: 17.39,
        taxTotal: 2.6,
        grandTotal: 19.99,
        items: [],
    } as unknown as TransactionJson;
    const refund = (total: string, tax = "") => ({ date: "2026-12-05", total, tax, notes: "" });

    it("converts server amounts to exact cents", () => {
        expect(toCents(19.99)).toBe(1999);
        expect(toCents(0.29)).toBe(29);
        expect(toCents(99_999_999.99)).toBe(9_999_999_999);
    });

    it("caps the total at what is left to refund", () => {
        expect(validateRefund(refund("10"), 1000)).toEqual({});
        expect(validateRefund(refund("10.01"), 1000)).toEqual({
            total: "Only 10.00 is left to refund",
        });
        expect(validateRefund(refund("1"), 0)).toEqual({ total: "Nothing is left to refund" });
        // Unknown remaining: the backend still checks, so only the basic rules apply here.
        expect(validateRefund(refund("500"), null)).toEqual({});
    });

    it("applies the expense totals rule", () => {
        expect(validateRefund({ ...refund("", "x"), date: "" }, 1000)).toEqual({
            date: "Enter a date",
            total: "Enter the total",
            tax: "Enter an amount like 12.34",
        });
        expect(validateRefund(refund("5", "5"), 1000).tax).toBe("Tax must be less than the total");
    });

    it("goes back to the original's pay account, keeping its store and person", () => {
        expect(buildRefund({ ...refund("5.50", "0.50"), notes: " broken " }, original)).toEqual({
            id: 0,
            date: new Date("2026-12-05"),
            type: TransactionTypeEnum.REFUND,
            notes: "broken",
            processed: false,
            items: [],
            payAccountId: null,
            counterpartyAccountId: 2,
            storeId: 7,
            personId: 4,
            refundOfId: 40,
            subtotal: 5,
            taxTotal: 0.5,
            grandTotal: 5.5,
            amount: 0,
        });
    });
});
