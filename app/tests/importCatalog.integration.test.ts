// The catalog import, against the seeded database. Every test runs in a transaction that is
// rolled back: the other test files use the same reference data.

import { Prisma, PrismaClient } from "@prisma/client";
import { CATALOG, MOVE_PRODUCTS, RENAME_PRODUCTS } from "../prisma/catalog";
import {
    assertNoRepeats,
    importCatalog,
    parseVariant,
    repeatedNames,
} from "../prisma/importCatalog";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
type Db = Prisma.TransactionClient;

afterAll(async () => {
    await disconnectLockObserver();
    await prisma.$disconnect();
});

class Rollback extends Error {}

async function rolledBack(work: (db: Db) => Promise<void>) {
    await expect(
        prisma.$transaction(
            async (db) => {
                await work(db);
                throw new Rollback();
            },
            { timeout: 60_000 },
        ),
    ).rejects.toBeInstanceOf(Rollback);
}

/** Leftovers of other test files would hide what the import does to the starter data. */
async function starterData(db: Db) {
    await db.recurringPayment.deleteMany();
    await db.transactionItem.updateMany({
        data: { variantId: null, categoryId: null, brandId: null },
    });
    await db.productVariant.deleteMany();
    const others = { name: { contains: "Test" } };
    await db.product.deleteMany({ where: others });
    await db.category.deleteMany({ where: others });
}

const snapshot = async (db: Db) => ({
    categories: await db.category.findMany({ orderBy: { id: "asc" } }),
    products: await db.product.findMany({ orderBy: { id: "asc" }, include: { variants: true } }),
});
const categoryNamed = (db: Db, name: string) =>
    db.category.findFirstOrThrow({ where: { name }, include: { parent: true } });
const productNamed = (db: Db, name: string) =>
    db.product.findFirstOrThrow({ where: { name }, include: { category: true, variants: true } });

it("lists the changes without writing, then makes exactly those, once", () =>
    rolledBack(async (db) => {
        await starterData(db);
        const before = await snapshot(db);
        const planned = await importCatalog(db, false);
        expect(planned.length).toBeGreaterThan(100);
        expect(await snapshot(db)).toEqual(before);

        expect(await importCatalog(db, true)).toEqual(planned);
        expect(await importCatalog(db, true)).toEqual([]);

        const after = await snapshot(db);
        // Everything that was there keeps its id, except the one removed category.
        const kept = new Set(after.categories.map((c) => c.id));
        expect(before.categories.filter((c) => !kept.has(c.id)).map((c) => c.name)).toEqual([
            "Miscellaneous",
        ]);
        const ids = new Set(after.products.map((p) => p.id));
        expect(before.products.every((p) => ids.has(p.id))).toBe(true);
        const names = after.products.map((p) => p.name.toLowerCase());
        expect(new Set(names).size).toBe(names.length);

        for (const [parent, children] of Object.entries(CATALOG)) {
            for (const [child, products] of Object.entries(children)) {
                expect((await categoryNamed(db, child)).parent?.name).toBe(parent);
                for (const [name, variants] of Object.entries(products)) {
                    const product = await productNamed(db, name);
                    expect(product.category.name).toBe(child);
                    expect(
                        product.variants
                            .map((v) => `${v.unitSize} ${v.unitType} ${v.description}`)
                            .sort(),
                    ).toEqual([...variants].sort());
                }
            }
        }
    }));

it("keeps what the user changed", () =>
    rolledBack(async (db) => {
        await starterData(db);
        const dairy = await categoryNamed(db, "Dairy");
        const milk = await productNamed(db, "Milk");
        const sugar = await productNamed(db, "Sugar");
        const cheese = await productNamed(db, "Cheese");
        const shopping = await categoryNamed(db, "Shopping");
        const babyCare = await categoryNamed(db, "Baby Care");
        const misc = await categoryNamed(db, "Miscellaneous");
        await db.productVariant.create({
            data: {
                productId: milk.id,
                unitSize: 3,
                unitType: "L",
                description: "Mine",
                active: true,
            },
        });
        await db.product.update({ where: { id: sugar.id }, data: { categoryId: dairy.id } });
        await db.product.update({ where: { id: cheese.id }, data: { active: false } });
        await db.category.update({
            where: { id: babyCare.id },
            data: { parentCategoryId: shopping.id },
        });
        await db.product.create({
            data: { name: "Odds and ends", active: true, categoryId: misc.id },
        });
        await db.product.create({ data: { name: "BEURRE", active: true, categoryId: misc.id } });

        await importCatalog(db, true);
        expect((await productNamed(db, "Lait")).variants.map((v) => v.description)).toEqual([
            "Mine",
        ]);
        expect((await productNamed(db, "Sucre")).category.name).toBe("Dairy & Alternatives");
        expect(await productNamed(db, "Fromage")).toMatchObject({ active: false, variants: [] });
        expect((await categoryNamed(db, "Baby Care")).parent?.name).toBe("Shopping");
        expect(await db.category.count({ where: { id: misc.id } })).toBe(1);
        expect(await db.product.count({ where: { name: "beurre" } })).toBe(1);
        expect((await productNamed(db, "beurre")).category.name).toBe("Miscellaneous");
    }));

it("renames a category in place, unless both names are in use", () =>
    rolledBack(async (db) => {
        await starterData(db);
        const dairy = await categoryNamed(db, "Dairy");
        const milk = await productNamed(db, "Milk");
        await importCatalog(db, true);
        expect((await categoryNamed(db, "Dairy & Alternatives")).id).toBe(dairy.id);
        expect((await productNamed(db, "Lait")).categoryId).toBe(dairy.id);
        expect(milk.categoryId).toBe(dairy.id);

        await db.category.create({ data: { name: "Dairy", active: true } });
        expect(await importCatalog(db, true)).toEqual([]);
        expect((await categoryNamed(db, "Dairy & Alternatives")).id).toBe(dairy.id);
    }));

it("renames the starter products in place, unless both names are in use", () =>
    rolledBack(async (db) => {
        await starterData(db);
        const starters = await db.product.findMany();
        const cheese = await productNamed(db, "Cheese");
        const mine = await db.product.create({
            data: { name: "fromage", active: true, categoryId: cheese.categoryId },
        });
        await importCatalog(db, true);

        const french = new Map(RENAME_PRODUCTS.map(({ from, to }) => [from, to]));
        const after = new Map((await db.product.findMany()).map((p) => [p.id, p.name]));
        for (const { id, name } of starters.filter((p) => p.id !== cheese.id)) {
            expect(after.get(id)).toBe(french.get(name) ?? name);
        }
        expect(after.get(cheese.id)).toBe("Cheese");
        expect(after.get(mine.id)).toBe("fromage");
        // Every starter product is one the catalog lists, so none gets a second, French copy.
        const listed = Object.values(CATALOG)
            .flatMap((c) => Object.values(c))
            .flatMap((p) => Object.keys(p));
        expect(
            starters.map((p) => french.get(p.name) ?? p.name).filter((n) => !listed.includes(n)),
        ).toEqual([]);
    }));

it("stops at a name it can't tell apart", () =>
    rolledBack(async (db) => {
        await starterData(db);
        const dairy = await categoryNamed(db, "Dairy");
        await db.product.create({ data: { name: "milk", active: true, categoryId: dairy.id } });
        await expect(importCatalog(db, true)).rejects.toThrow(/two products named "milk"/i);
    }));

describe("deleting the unused category (R1-24-F1)", () => {
    const draftWithItem = (db: Db, categoryId: number) =>
        db.transaction.create({
            data: {
                date: new Date("2032-01-01T00:00:00.000Z"),
                type: "Expense",
                processed: true,
                items: { create: { description: "Kept", quantity: 1, categoryId } },
            },
            include: { items: true },
        });
    const uses: [string, (db: Db, categoryId: number) => Promise<() => Promise<unknown>>][] = [
        [
            "a transaction item",
            async (db, categoryId) => {
                const { items } = await draftWithItem(db, categoryId);
                return async () =>
                    (await db.transactionItem.findUniqueOrThrow({ where: { id: items[0].id } }))
                        .categoryId;
            },
        ],
        [
            "a recurring payment",
            async (db, categoryId) => {
                const account = await db.account.create({
                    data: { name: "Import", accountType: "Debit", currency: "CAD", active: true },
                });
                const { id } = await db.recurringPayment.create({
                    data: {
                        name: "Import",
                        amount: 5,
                        dayOfMonth: 1,
                        startMonth: "2032-01",
                        payAccountId: account.id,
                        categoryId,
                    },
                });
                return async () =>
                    (await db.recurringPayment.findUniqueOrThrow({ where: { id } })).categoryId;
            },
        ],
        [
            "a child category",
            async (db, categoryId) => {
                const { id } = await db.category.create({
                    data: { name: "Import child", active: true, parentCategoryId: categoryId },
                });
                return async () =>
                    (await db.category.findUniqueOrThrow({ where: { id } })).parentCategoryId;
            },
        ],
    ];

    it.each(uses)("keeps it, and the reference, when it is used by %s", (_name, use) =>
        rolledBack(async (db) => {
            await starterData(db);
            const { id } = await categoryNamed(db, "Miscellaneous");
            const reference = await use(db, id);
            const planned = await importCatalog(db, false);
            expect(planned.join()).not.toContain("Miscellaneous");
            expect(await importCatalog(db, true)).toEqual(planned);
            expect(await db.category.count({ where: { id } })).toBe(1);
            expect(await reference()).toBe(id);
        }),
    );

    it("waits for an item being saved with it, then keeps it", async () => {
        const { id } = await prisma.category.findFirstOrThrow({ where: { name: "Miscellaneous" } });
        expect((await importCatalog(prisma, false)).join()).toContain("Delete unused category");
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const saving = prisma.$transaction(
            async (db) => {
                const saved = await draftWithItem(db, id);
                held();
                await released;
                return saved;
            },
            { timeout: 20_000 },
        );
        await holding;
        let changes: string[] = [];
        let itemCategory: number | null = null;
        const importing = rolledBack(async (db) => {
            changes = await importCatalog(db, true);
            const item = await db.transactionItem.findFirst({ where: { categoryId: id } });
            itemCategory = item?.categoryId ?? null;
        });
        try {
            await waitForLockWait("Category");
        } finally {
            release();
        }
        const saved = await saving;
        try {
            await importing;
            expect(changes.length).toBeGreaterThan(100);
            expect(changes.join()).not.toContain("Miscellaneous");
            expect(itemCategory).toBe(id);
        } finally {
            await prisma.transactionItem.deleteMany({ where: { transactionId: saved.id } });
            await prisma.transaction.delete({ where: { id: saved.id } });
        }
    });
});

describe("moving a category (R1-24-F2)", () => {
    it.each([
        ["directly", []],
        ["further down", ["Between"]],
    ])("refuses a destination %s inside it, and changes nothing", (_name, between) =>
        rolledBack(async (db) => {
            await starterData(db);
            let parentCategoryId = (await categoryNamed(db, "Baby Care")).id;
            for (const name of [...between, "Family & Kids"]) {
                const data = { name, active: true, parentCategoryId };
                parentCategoryId = (await db.category.create({ data })).id;
            }
            for (const apply of [false, true]) {
                await expect(importCatalog(db, apply)).rejects.toThrow(
                    /Can't move category Baby Care .* inside Baby Care itself/,
                );
            }
            expect((await categoryNamed(db, "Baby Care")).parent?.name).toBe("Household");
        }),
    );

    it("moves it when the destination is elsewhere, also below another category", () =>
        rolledBack(async (db) => {
            await starterData(db);
            const parentCategoryId = (await categoryNamed(db, "Household")).id;
            await db.category.create({
                data: { name: "Family & Kids", active: true, parentCategoryId },
            });
            await importCatalog(db, true);
            expect((await categoryNamed(db, "Baby Care")).parent?.name).toBe("Family & Kids");
            expect((await categoryNamed(db, "Family & Kids")).parent?.name).toBe("Household");
        }));
});

describe("the catalog", () => {
    const products = Object.values(CATALOG).flatMap((c) => Object.values(c));

    it("has no category or product twice", () => {
        expect(() => assertNoRepeats(CATALOG)).not.toThrow();
    });

    it("lists every product that is renamed or moved", () => {
        const listed = products.flatMap((p) => Object.keys(p));
        const names = [...RENAME_PRODUCTS.map((r) => r.to), ...MOVE_PRODUCTS.map((m) => m.name)];
        expect(names.filter((name) => !listed.includes(name))).toEqual([]);
    });

    it("compares names without case, accents or outer spaces, like the import (R1-24-F3)", () => {
        expect(repeatedNames(["Café", "Tea", "cafe", " CAFÉ "])).toEqual(["cafe", " CAFÉ "]);
        expect(() => assertNoRepeats({ A: { Drinks: { Café: [], Cafe: [] } } })).toThrow(/Cafe/);
        expect(() => assertNoRepeats({ Santé: { Sante: {} } })).toThrow(/Sante/);
    });

    it("gives every product variants the database accepts", () => {
        for (const [name, texts] of products.flatMap((p) => Object.entries(p))) {
            const sizes = texts.map(parseVariant).map((v) => `${v.unitSize} ${v.unitType}`);
            expect([name, sizes.length]).not.toEqual([name, 0]);
            // The database allows each size and unit once per product.
            expect([name, new Set(sizes).size]).toEqual([name, sizes.length]);
        }
    });

    it.each(["0.355 L Can", "1 Box Box", "0 L Nothing", "1 L"])("refuses %s", (text) => {
        expect(() => parseVariant(text)).toThrow(/Invalid variant/);
    });
});
