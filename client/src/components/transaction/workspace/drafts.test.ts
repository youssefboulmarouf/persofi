import { TransactionJson } from "../../../model/PersofiModels";
import { dateOnly, itemFieldOf, moneyText, rowsFromItems } from "./drafts";

describe("opening a stored draft", () => {
    it("reads the stored calendar day, whatever the time zone", () => {
        expect(dateOnly("2026-12-01T00:00:00.000Z")).toBe("2026-12-01");
        expect(dateOnly(new Date("2026-12-31T00:00:00.000Z"))).toBe("2026-12-31");
    });

    it("writes amounts as the form types them", () => {
        expect(moneyText(21.5)).toBe("21.50");
        expect(moneyText(0.1)).toBe("0.10");
        expect(moneyText(0)).toBe("0.00");
        expect(moneyText(0, true)).toBe("");
        expect(moneyText(1.5, true)).toBe("1.50");
    });

    it("turns stored items into rows in order, with fresh stable keys", () => {
        let n = 0;
        const draft = {
            items: [
                {
                    id: 1,
                    description: "Milk",
                    quantity: 0.45,
                    unitPrice: 2.99,
                    lineTotal: 1.35,
                    transactionId: 5,
                    variantId: 5,
                    categoryId: 3,
                    brandId: null,
                },
                {
                    id: 2,
                    description: null,
                    quantity: 2,
                    unitPrice: 3,
                    lineTotal: 6,
                    transactionId: 5,
                    variantId: null,
                    categoryId: null,
                    brandId: 6,
                },
            ],
        } as unknown as TransactionJson;
        expect(rowsFromItems(draft, () => `row-${++n}`)).toEqual([
            {
                key: "row-1",
                description: "Milk",
                quantity: "0.45",
                unitPrice: "2.99",
                lineTotal: "1.35",
                categoryId: 3,
                variantId: 5,
                brandId: null,
                lastTyped: "unitPrice",
            },
            {
                key: "row-2",
                description: "",
                quantity: "2",
                unitPrice: "3.00",
                lineTotal: "6.00",
                categoryId: null,
                variantId: null,
                brandId: 6,
                lastTyped: "unitPrice",
            },
        ]);
    });
});

describe("itemFieldOf", () => {
    it("reads the row position and field of an item error", () => {
        expect(itemFieldOf("items[2].lineTotal")).toEqual({ index: 2, field: "lineTotal" });
        expect(itemFieldOf("items[0].variantId")).toEqual({ index: 0, field: "variantId" });
    });

    it("is null for anything else", () => {
        expect(itemFieldOf("grandTotal")).toBeNull();
        expect(itemFieldOf(null)).toBeNull();
        expect(itemFieldOf("items[x].lineTotal")).toBeNull();
    });
});
