import {
    ItemRow,
    ItemizationStatus,
    allocationOf,
    buildItems,
    editRow,
    emptyRow,
    hasLineMismatch,
    isBlank,
    lineTotalCents,
    rowErrors,
    unitPriceCents,
} from "./itemRows";

const row = (fields: Partial<ItemRow> = {}): ItemRow => ({
    ...emptyRow("r"),
    description: "item",
    ...fields,
});
/** A row as the backend tests build it: quantity, unit price and line total as given. */
const item = (quantity: string, unitPrice: string, lineTotal: string) =>
    row({ quantity, unitPrice, lineTotal });

const typed = (start: ItemRow, ...steps: [keyof ItemRow & string, string][]) =>
    steps.reduce((r, [field, value]) => editRow(r, field as never, value), start);

describe("line arithmetic", () => {
    it("rounds quantity × price half-up to the cent", () => {
        expect(lineTotalCents(45, 299)).toBe(135); // 0.45 × 2.99 = 1.3455
        expect(lineTotalCents(50, 1)).toBe(1); // 0.5 × 0.01 = 0.005 → 0.01
        expect(lineTotalCents(100, 1999)).toBe(1999);
    });

    it("stays exact at the column limit", () => {
        expect(lineTotalCents(9_999_999_999, 100)).toBe(9_999_999_999);
    });

    it("rounds line total ÷ quantity half-up to the cent", () => {
        expect(unitPriceCents(1000, 300)).toBe(333);
        expect(unitPriceCents(1001, 200)).toBe(501); // 5.005 → 5.01
    });
});

describe("editRow", () => {
    it("recalculates the line total as quantity or price is typed", () => {
        const r = typed(emptyRow("a"), ["unitPrice", "3.2"], ["unitPrice", "3.25"]);
        expect(r.lineTotal).toBe("3.25");
        expect(editRow(r, "quantity", "2").lineTotal).toBe("6.50");
    });

    it("works out the unit price when the line total is typed", () => {
        const r = typed(emptyRow("a"), ["quantity", "2"], ["lineTotal", "7"]);
        expect(r.unitPrice).toBe("3.50");
        // Quantity then follows the typed line total: the price changes, the total doesn't.
        const weighed = editRow(r, "quantity", "4");
        expect(weighed).toMatchObject({ lineTotal: "7", unitPrice: "1.75" });
    });

    it("clears the derived amount when its source is cleared", () => {
        expect(typed(emptyRow("a"), ["unitPrice", "4"], ["unitPrice", ""]).lineTotal).toBe("");
        expect(typed(emptyRow("a"), ["lineTotal", "4"], ["lineTotal", ""]).unitPrice).toBe("");
    });

    it("leaves the other amount alone while the input can't be read", () => {
        const r = typed(emptyRow("a"), ["unitPrice", "4"], ["quantity", "abc"]);
        expect(r.lineTotal).toBe("4.00");
    });

    it("doesn't change the amounts when the description changes", () => {
        const r = typed(emptyRow("a"), ["lineTotal", "9.99"], ["description", "Milk"]);
        expect(r).toMatchObject({ description: "Milk", lineTotal: "9.99", unitPrice: "9.99" });
    });
});

describe("rowErrors", () => {
    it("ignores a blank row, including one with only the default quantity", () => {
        expect(isBlank(emptyRow("a"))).toBe(true);
        expect(rowErrors(emptyRow("a"))).toEqual({});
        expect(isBlank({ ...emptyRow("a"), categoryId: 3 })).toBe(false);
    });

    it("needs a description or a variant, a quantity above 0 and an amount", () => {
        expect(rowErrors(row({ description: "", quantity: "0", lineTotal: "" }))).toEqual({
            description: "Describe the item or pick a variant",
            quantity: "Quantity must be more than 0",
        });
        expect(rowErrors(row({ description: "", variantId: 5, lineTotal: "2" }))).toEqual({});
        expect(rowErrors(row({ lineTotal: "" }))).toEqual({
            lineTotal: "Enter a price or line total",
        });
    });

    it("rejects unreadable or over-precise amounts", () => {
        expect(rowErrors(row({ quantity: "1.234", unitPrice: "x", lineTotal: "1.999" }))).toEqual({
            quantity: "Use at most 2 decimal places",
            unitPrice: "Enter an amount like 12.34",
            lineTotal: "Use at most 2 decimal places",
        });
        expect(rowErrors(row({ quantity: "two", lineTotal: "1" })).quantity).toBe(
            "Enter a quantity like 12.34",
        );
    });

    it("keeps a raw description that maps to nothing", () => {
        expect(rowErrors(row({ description: "MYSTERY SKU 4471", lineTotal: "2" }))).toEqual({});
    });
});

// Same cases as app/tests/TransactionAllocation.test.ts, so the two can't drift apart.
describe("allocationOf mirrors the backend's computeAllocation", () => {
    it("is NOT_ITEMIZED without items", () => {
        expect(allocationOf(2000, [])).toEqual({
            targetCents: 2000,
            allocatedCents: 0,
            unallocatedCents: 2000,
            status: ItemizationStatus.NOT_ITEMIZED,
        });
        expect(allocationOf(2000, [emptyRow("blank")]).status).toBe(ItemizationStatus.NOT_ITEMIZED);
    });

    it("is PARTIAL when items cover part of the subtotal", () => {
        expect(allocationOf(2000, [item("2", "3.25", "6.50")])).toEqual({
            targetCents: 2000,
            allocatedCents: 650,
            unallocatedCents: 1350,
            status: ItemizationStatus.PARTIAL,
        });
    });

    it("is COMPLETE when items add up to the subtotal exactly", () => {
        const a = allocationOf(30, [item("1", "0.10", "0.10"), item("1", "0.20", "0.20")]);
        expect(a.status).toBe(ItemizationStatus.COMPLETE);
        expect(a.unallocatedCents).toBe(0);
    });

    it("accepts weighted quantities rounded half-up", () => {
        // 0.45 kg × 2.99 = 1.3455 → 1.35 (the column holds 2 decimals of quantity)
        expect(allocationOf(135, [item("0.45", "2.99", "1.35")]).status).toBe(
            ItemizationStatus.COMPLETE,
        );
    });

    it("is NEEDS_REVIEW when items exceed the subtotal", () => {
        expect(allocationOf(500, [item("1", "6.00", "6.00")])).toEqual({
            targetCents: 500,
            allocatedCents: 600,
            unallocatedCents: -100,
            status: ItemizationStatus.NEEDS_REVIEW,
        });
    });

    it("is NEEDS_REVIEW when a line total disagrees with quantity × unit price", () => {
        const r = item("2", "3.00", "5.00");
        expect(hasLineMismatch(r)).toBe(true);
        expect(allocationOf(2000, [r]).status).toBe(ItemizationStatus.NEEDS_REVIEW);
    });

    it("has no status while the subtotal isn't known yet", () => {
        expect(allocationOf(null, [item("1", "2.00", "2.00")])).toEqual({
            targetCents: null,
            allocatedCents: 200,
            unallocatedCents: null,
            status: null,
        });
    });
});

describe("buildItems", () => {
    const refs = {
        categoryIds: new Set([3]),
        brandIds: new Set([6]),
        variantLabels: new Map([[5, "Milk — 2% (1/L)"]]),
    };

    it("sends filled rows in order with exact amounts, leaving blank rows out", () => {
        const rows = [
            typed(emptyRow("a"), ["description", " Bread "], ["unitPrice", "0.1"]),
            emptyRow("blank"),
            {
                ...typed(emptyRow("b"), ["quantity", "0.45"], ["unitPrice", "2.99"]),
                description: "",
                variantId: 5,
                categoryId: 3,
                brandId: 6,
            },
        ];
        expect(buildItems(rows, refs)).toEqual([
            {
                id: 0,
                transactionId: 0,
                description: "Bread",
                quantity: 1,
                unitPrice: 0.1,
                lineTotal: 0.1,
                categoryId: null,
                variantId: null,
                brandId: null,
            },
            {
                id: 0,
                transactionId: 0,
                description: "Milk — 2% (1/L)",
                quantity: 0.45,
                unitPrice: 2.99,
                lineTotal: 1.35,
                categoryId: 3,
                variantId: 5,
                brandId: 6,
            },
        ]);
    });

    it("never sends an id the form's lists don't confirm", () => {
        const [sent] = buildItems([row({ lineTotal: "1", categoryId: 99, brandId: 98 })], refs);
        expect(sent).toMatchObject({ categoryId: null, brandId: null, variantId: null });
    });

    it("refuses rows that didn't pass validation", () => {
        expect(() => buildItems([row({ quantity: "0", lineTotal: "1" })], refs)).toThrow();
    });
});
