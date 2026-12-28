// R1-25: deleting a category, product or variant never changes a past item.

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
let categoryId: number;
let productId: number;
let variantId: number;
let transactionIds: number[] = [];

beforeEach(async () => {
    transactionIds = [];
    categoryId = (await prisma.category.create({ data: { name: "Delete Test", active: true } })).id;
    const product = await prisma.product.create({
        data: {
            name: "Delete Test",
            active: true,
            categoryId,
            variants: {
                create: [
                    { unitSize: 1, unitType: "Kg", description: "Used", active: true },
                    { unitSize: 2, unitType: "Kg", description: "Unused", active: true },
                ],
            },
        },
        include: { variants: { orderBy: { unitSize: "asc" } } },
    });
    productId = product.id;
    variantId = product.variants[0].id;
});

afterEach(async () => {
    const where = { transactionId: { in: transactionIds } };
    await prisma.transactionItem.deleteMany({ where });
    await prisma.transaction.deleteMany({ where: { id: { in: transactionIds } } });
    await prisma.recurringPayment.deleteMany({ where: { name: "Delete Test" } });
    await prisma.account.deleteMany({ where: { name: "Delete Test" } });
    await prisma.productVariant.deleteMany({ where: { productId } });
    await prisma.product.deleteMany({ where: { id: productId } });
    await prisma.category.deleteMany({ where: { parentCategoryId: categoryId } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
});

afterAll(async () => {
    await disconnectLockObserver();
    await prisma.$disconnect();
});

type Uses = { categoryId?: number; variantId?: number };
const itemWith = (uses: Uses) => ({
    data: {
        date: new Date("2030-01-15T00:00:00.000Z"),
        type: "Expense",
        processed: true,
        items: { create: { description: "Kept", quantity: 1, ...uses } },
    },
});
async function useIn(uses: Uses) {
    transactionIds.push((await prisma.transaction.create(itemWith(uses))).id);
}

/** Everything a delete could change. */
const stored = () =>
    Promise.all([
        prisma.category.findMany({ orderBy: { id: "asc" } }),
        prisma.product.findMany({ where: { id: productId } }),
        prisma.productVariant.findMany({ where: { productId }, orderBy: { id: "asc" } }),
        prisma.transactionItem.findMany({ orderBy: { id: "asc" } }),
        prisma.recurringPayment.findMany({ orderBy: { id: "asc" } }),
        prisma.balance.findMany({ orderBy: { id: "asc" } }),
        prisma.transaction.findMany({ orderBy: { id: "asc" } }), // With their processed state.
    ]);

async function expectRefused(path: string, code: string) {
    const before = await stored();
    const res = await request(app).delete(path);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(code);
    expect(res.body.message).toMatch(/can't be deleted/);
    expect(await stored()).toEqual(before);
}

const removeProduct = async () => {
    await prisma.productVariant.deleteMany({ where: { productId } });
    await prisma.product.delete({ where: { id: productId } });
};

const addChild = () =>
    prisma.category.create({
        data: { name: "Delete Test Child", active: true, parentCategoryId: categoryId },
    });
const usedBy: Record<string, () => Promise<unknown>> = {
    "a single item": async () => {
        await removeProduct();
        await useIn({ categoryId });
    },
    "a product": async () => undefined, // The one every test starts with.
    "a recurring payment": async () => {
        await removeProduct();
        const account = await prisma.account.create({
            data: { name: "Delete Test", accountType: "Debit", currency: "CAD", active: true },
        });
        await prisma.recurringPayment.create({
            data: {
                name: "Delete Test",
                amount: 5,
                dayOfMonth: 1,
                startMonth: "2030-01",
                payAccountId: account.id,
                categoryId,
            },
        });
    },
};

describe("a category", () => {
    describe.each(Object.entries(usedBy))("used by %s", (_name, use) => {
        it("is refused", async () => {
            await use();
            await expectRefused(`/api/categories/${categoryId}`, "CATEGORY_IN_USE");
        });

        it("is refused when it has subcategories too, and those stay (F1)", async () => {
            await use();
            await addChild();
            await expectRefused(`/api/categories/${categoryId}`, "CATEGORY_IN_USE");
        });
    });

    it("is deleted when nothing uses it", async () => {
        await removeProduct();
        expect((await request(app).delete(`/api/categories/${categoryId}`)).status).toBe(204);
        expect(await prisma.category.count({ where: { id: categoryId } })).toBe(0);
    });

    it("is deactivated with its subcategories when nothing uses it", async () => {
        await removeProduct();
        const child = await addChild();
        expect((await request(app).delete(`/api/categories/${categoryId}`)).status).toBe(204);
        const left = await prisma.category.findMany({
            where: { id: { in: [categoryId, child.id] } },
        });
        expect(left.map((c) => c.active)).toEqual([false, false]);
    });
});

describe("a product", () => {
    it("is refused, with all its variants, when an item uses one of them", async () => {
        await useIn({ variantId });
        await expectRefused(`/api/products/${productId}`, "PRODUCT_IN_USE");
    });

    it("is deleted with its variants when no item uses them", async () => {
        expect((await request(app).delete(`/api/products/${productId}`)).status).toBe(204);
        expect(await prisma.product.count({ where: { id: productId } })).toBe(0);
        expect(await prisma.productVariant.count({ where: { productId } })).toBe(0);
    });
});

describe("a variant", () => {
    it("is refused when an item uses it", async () => {
        await useIn({ variantId });
        await expectRefused(`/api/variants/${variantId}`, "VARIANT_IN_USE");
    });

    it("is deleted when no item uses it", async () => {
        expect((await request(app).delete(`/api/variants/${variantId}`)).status).toBe(204);
        const left = await prisma.productVariant.findMany({ where: { productId } });
        expect(left.map((v) => v.description)).toEqual(["Unused"]);
    });

    it("can't repeat a size the product has, when added or edited", async () => {
        const before = await stored();
        const variant = { productId, unitSize: 1, unitType: "Kg", description: "x", active: true };
        const added = await request(app).post("/api/variants").send(variant);
        const { id } = before[2][1];
        const edited = await request(app)
            .put(`/api/variants/${id}`)
            .send({ ...variant, id });
        for (const res of [added, edited]) {
            expect(res.status).toBe(409);
            expect(res.body.code).toBe("VARIANT_EXISTS");
        }
        expect(await stored()).toEqual(before);
    });
});

describe("deactivating (F2, F3)", () => {
    const put = (path: string, body?: object) => request(app).put(`/api/${path}`).send(body);

    // Between loading a dialog and pressing its button, another tab may have changed the entity.
    it("a category changes only its flag and its subcategories'", async () => {
        const child = await addChild();
        const elsewhere = await prisma.category.findFirstOrThrow({ where: { name: "Health" } });
        await prisma.category.update({
            where: { id: categoryId },
            data: { name: "Delete Test Newer", parentCategoryId: elsewhere.id },
        });
        await useIn({ categoryId });
        const [categories, ...rest] = await stored();
        const res = await put(`categories/${categoryId}/deactivate`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ name: "Delete Test Newer", active: false });
        const off = [categoryId, child.id];
        expect(await stored()).toEqual([
            categories.map((c) => (off.includes(c.id) ? { ...c, active: false } : c)),
            ...rest,
        ]);
    });

    it("a product changes only its flag and those of the variants it has now", async () => {
        const elsewhere = await prisma.category.findFirstOrThrow({ where: { name: "Health" } });
        await prisma.product.update({
            where: { id: productId },
            data: { name: "Newer", categoryId: elsewhere.id },
        });
        await prisma.productVariant.create({
            data: { productId, unitSize: 3, unitType: "L", description: "Newer", active: true },
        });
        await useIn({ variantId });
        const [categories, products, variants, ...rest] = await stored();
        const res = await put(`products/${productId}/deactivate`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ name: "Newer", active: false });
        expect(variants).toHaveLength(3);
        expect(await stored()).toEqual([
            categories,
            products.map((p) => ({ ...p, active: false })),
            variants.map((v) => ({ ...v, active: false })),
            ...rest,
        ]);
    });

    it("a variant changes only its flag", async () => {
        const other = await prisma.product.findFirstOrThrow({ where: { NOT: { id: productId } } });
        await prisma.productVariant.update({
            where: { id: variantId },
            data: { description: "Newer", unitSize: 77, unitType: "L", productId: other.id },
        });
        await useIn({ variantId });
        const all = () => prisma.productVariant.findMany({ orderBy: { id: "asc" } });
        const variants = await all();
        const [, , , items] = await stored();
        try {
            const res = await put(`variants/${variantId}/deactivate`);
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ description: "Newer", unitSize: 77, active: false });
            expect(await all()).toEqual(
                variants.map((v) => (v.id === variantId ? { ...v, active: false } : v)),
            );
            expect((await stored())[3]).toEqual(items);
        } finally {
            await prisma.productVariant.update({ where: { id: variantId }, data: { productId } });
        }
    });

    it("a product saved as inactive takes along variants the client didn't know", async () => {
        const body = { id: productId, name: "Renamed", categoryId, active: false, variants: [] };
        const res = await put(`products/${productId}`, body);
        expect(res.status).toBe(200);
        const [, [product], variants] = await stored();
        expect(product).toMatchObject({ name: "Renamed", active: false });
        expect(variants.map((v) => v.active)).toEqual([false, false]);
    });

    it("a product saved as active leaves its variants alone", async () => {
        await prisma.productVariant.update({ where: { id: variantId }, data: { active: false } });
        const [, , variants] = await stored();
        const body = { id: productId, name: "Renamed", categoryId, active: true, variants: [] };
        expect((await put(`products/${productId}`, body)).status).toBe(200);
        expect((await stored())[2]).toEqual(variants);
    });

    // The last variant is locked elsewhere, so the change fails after the product was written.
    it.each(["deactivate", "save as inactive"])(
        "a product changes entirely or not at all: %s",
        async (how) => {
            const before = await stored();
            let release!: () => void;
            let held!: () => void;
            const released = new Promise<void>((resolve) => (release = resolve));
            const holding = new Promise<void>((resolve) => (held = resolve));
            const blocking = prisma.$transaction(
                async (tx) => {
                    const { id } = before[2][1];
                    await tx.$queryRaw`SELECT id FROM ProductVariant WHERE id = ${id} FOR UPDATE`;
                    held();
                    await released;
                },
                { timeout: 20_000 },
            );
            await holding;
            try {
                const res =
                    how === "deactivate"
                        ? await put(`products/${productId}/deactivate`)
                        : await put(`products/${productId}`, {
                              id: productId,
                              name: "Renamed",
                              categoryId,
                              active: false,
                          });
                expect(res.status).toBe(409);
                expect(res.body.code).toBe("POSTING_CONFLICT");
            } finally {
                release();
                await blocking;
            }
            expect(await stored()).toEqual(before);
        },
        15_000,
    );

    it.each(["categories", "products", "variants"])("answers 404 for unknown %s", async (path) => {
        const res = await put(`${path}/999999999/deactivate`);
        expect(res.status).toBe(404);
        expect(res.body.code).toBe("NOT_FOUND");
    });
});

it.each(["categories", "products", "variants"])("answers 404 for unknown %s", async (path) => {
    const res = await request(app).delete(`/api/${path}/999999999`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
});

describe("while an item is being saved", () => {
    it.each([
        ["category", "Category", "CATEGORY_IN_USE"],
        ["product", "ProductVariant", "PRODUCT_IN_USE"],
        ["variant", "ProductVariant", "VARIANT_IN_USE"],
    ])("the delete of its %s waits, then is refused", async (kind, table, code) => {
        if (kind === "category") await removeProduct();
        const uses = kind === "category" ? { categoryId } : { variantId };
        const path = {
            category: `/api/categories/${categoryId}`,
            product: `/api/products/${productId}`,
            variant: `/api/variants/${variantId}`,
        }[kind]!;
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const saving = prisma.$transaction(
            async (tx) => {
                transactionIds.push((await tx.transaction.create(itemWith(uses))).id);
                held();
                await released;
            },
            { timeout: 20_000 },
        );
        await holding;
        const deleting = request(app)
            .delete(path)
            .then((r) => r);
        try {
            await waitForLockWait(table);
        } finally {
            release();
        }
        await saving;
        const res = await deleting;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe(code);
        const item = await prisma.transactionItem.findFirstOrThrow({
            where: { transactionId: transactionIds[0] },
        });
        expect(item).toMatchObject(uses);
    });
});
