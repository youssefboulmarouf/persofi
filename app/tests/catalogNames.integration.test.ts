// R1-27: category and product names are used once, and categories never form a loop.

import { spawn } from "child_process";
import path from "path";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";
import { overlapped as overlap } from "./support/overlap";

const prisma = new PrismaClient();
let top: number;
let middle: number;
let bottom: number;
let product: number;

const newCategory = async (name: string, parentCategoryId: number | null = null) =>
    (await prisma.category.create({ data: { name, active: true, parentCategoryId } })).id;
const newProduct = async (name: string) =>
    (await prisma.product.create({ data: { name, active: true, categoryId: top } })).id;

let known: { categories: number[]; products: number[] };
beforeEach(async () => {
    known = {
        categories: (await prisma.category.findMany()).map((c) => c.id),
        products: (await prisma.product.findMany()).map((p) => p.id),
    };
    top = await newCategory("Names Café");
    middle = await newCategory("Names Middle", top);
    bottom = await newCategory("Names Bottom", middle);
    product = await newProduct("Names Café");
});
afterEach(async () => {
    await prisma.product.deleteMany({ where: { id: { notIn: known.products } } });
    const added = { id: { notIn: known.categories } };
    await prisma.category.updateMany({ where: added, data: { parentCategoryId: null } });
    await prisma.category.deleteMany({ where: added });
});
afterAll(async () => {
    await disconnectLockObserver();
    await prisma.$disconnect();
});

const stored = () =>
    Promise.all([
        prisma.category.findMany({ orderBy: { id: "asc" } }),
        prisma.product.findMany({ orderBy: { id: "asc" } }),
    ]);
const post = (kind: string, body: object) =>
    request(app)
        .post(`/api/${kind}`)
        .send({ active: true, categoryId: top, ...body });
const put = (kind: string, id: number, body: object) =>
    request(app)
        .put(`/api/${kind}/${id}`)
        .send({ id, active: true, categoryId: top, ...body });

const kinds = [
    ["categories", "CATEGORY_EXISTS", newCategory],
    ["products", "PRODUCT_EXISTS", newProduct],
] as const;

describe.each(kinds)("a name in %s", (kind, code, add) => {
    it.each(["Names Café", "names CAFÉ", "Names Cafe", "  Names Café ", "Names Cafe\u0301"])(
        "is refused when it exists: %p, added or renamed",
        async (name) => {
            const other = await add("Names Other");
            const before = await stored();
            for (const res of [await post(kind, { name }), await put(kind, other, { name })]) {
                expect(res.status).toBe(409);
                expect(res.body.code).toBe(code);
                expect(res.body.message).toContain('"Names Café"');
            }
            expect(await stored()).toEqual(before);
        },
    );

    it("is refused when an inactive one has it, and says so", async () => {
        const id = kind === "categories" ? top : product;
        if (kind === "categories") {
            await prisma.category.update({ where: { id }, data: { active: false } });
        } else await prisma.product.update({ where: { id }, data: { active: false } });
        const before = await stored();
        const res = await post(kind, { name: "Names Café" });
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ code, message: expect.stringContaining("an inactive") });
        expect(await stored()).toEqual(before);
    });

    it.each([undefined, null, "", "  ", 5])("is refused when it is %p", async (name) => {
        const id = kind === "categories" ? top : product;
        const before = await stored();
        for (const res of [await post(kind, { name }), await put(kind, id, { name })]) {
            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "name" });
        }
        expect(await stored()).toEqual(before);
    });

    it("is saved without its outer spaces, and its own case and accents can change", async () => {
        const added = await post(kind, { name: "  Names Other " });
        expect(added.status).toBe(201);
        expect(added.body.name).toBe("Names Other");
        const renamed = await put(kind, added.body.id, { name: "names öther" });
        expect(renamed.status).toBe(200);
        expect(renamed.body.name).toBe("names öther");
    });

    it("that was repeated before the rule can still be saved, or changed to a free one", async () => {
        const repeat = await add("names cafe");
        const same = await put(kind, repeat, { name: "names cafe", active: false });
        expect(same.status).toBe(200);
        expect(same.body.active).toBe(false);
        expect((await put(kind, repeat, { name: "Names Free" })).status).toBe(200);
    });

    // One change is held after its check and before its commit; the other must wait for it.
    it.each(["added", "renamed"])("can't be taken twice at the same time: %s", async (how) => {
        const others = [await add("Names Other 1"), await add("Names Other 2")];
        const send = (i: number) =>
            how === "added"
                ? post(kind, { name: "Names Twin" })
                : put(kind, others[i], { name: "Names Twin" });
        const table = kind === "categories" ? "Category" : "Product";
        const responses = await overlapped(
            table,
            () => send(0),
            () => send(1),
        );
        expect(responses.map((r) => r.status).sort()).toEqual([how === "added" ? 201 : 200, 409]);
        expect(responses.find((r) => r.status === 409)!.body.code).toBe(code);
        const rows = (await stored())[kind === "categories" ? 0 : 1];
        expect(rows.filter((r) => r.name === "Names Twin")).toHaveLength(1);
    });
});

const overlapped = (
    table: "Category" | "Product",
    first: () => request.Test,
    second: () => request.Test,
) => overlap(prisma, table, table === "Category" ? bottom : product, first, second);

describe("a category's parent", () => {
    it.each([
        ["itself", () => top],
        ["its child", () => middle],
        ["a category further down", () => bottom],
    ])("can't be %s", async (_name, parent) => {
        const before = await stored();
        const res = await put("categories", top, {
            name: "Names Café",
            parentCategoryId: parent(),
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("CATEGORY_LOOP");
        expect(await stored()).toEqual(before);
    });

    it.each([999_999_999, 0, -1, 1.5, "none"])(
        "can't be %p, which doesn't exist",
        async (parent) => {
            const before = await stored();
            const body = { name: "Names Orphan", parentCategoryId: parent };
            for (const res of [
                await post("categories", body),
                await put("categories", top, body),
            ]) {
                expect(res.status).toBe(400);
                expect(res.body).toMatchObject({
                    code: "VALIDATION_ERROR",
                    field: "parentCategoryId",
                });
            }
            expect(await stored()).toEqual(before);
        },
    );

    it("is saved with a new category when it exists", async () => {
        const res = await post("categories", { name: "Names Child", parentCategoryId: bottom });
        expect(res.status).toBe(201);
        expect(res.body.parentCategoryId).toBe(bottom);
    });

    it.each(["added", "moved"])("can't be one being deleted: %s", async (how) => {
        const parent = await newCategory("Names Leaving");
        const before = await stored();
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const deleting = prisma.$transaction(
            async (tx) => {
                await tx.category.delete({ where: { id: parent } });
                held();
                await released;
            },
            { timeout: 20_000 },
        );
        await holding;
        const body = { name: "Names Orphan", parentCategoryId: parent };
        const saving = (
            how === "added" ? post("categories", body) : put("categories", bottom, body)
        ).then((r) => r);
        try {
            await waitForLockWait("Category");
        } finally {
            release();
            await deleting;
        }
        const res = await saving;
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "parentCategoryId" });
        const [categories, products] = before;
        expect(await stored()).toEqual([categories.filter((c) => c.id !== parent), products]);
    });

    it("can be any other category, or none", async () => {
        for (const parentCategoryId of [top, null]) {
            const res = await put("categories", bottom, { name: "Names Bottom", parentCategoryId });
            expect(res.status).toBe(200);
            expect(res.body.parentCategoryId).toBe(parentCategoryId);
        }
    });

    it("that was in a loop before the rule can be fixed", async () => {
        await prisma.category.update({ where: { id: top }, data: { parentCategoryId: bottom } });
        const body = { name: "Names Café", parentCategoryId: bottom };
        expect((await put("categories", top, { ...body, name: "Names New" })).status).toBe(200);
        const fixed = await put("categories", top, { ...body, parentCategoryId: null });
        expect(fixed.status).toBe(200);
    });

    it("can't form a loop with one moved at the same time", async () => {
        const a = await newCategory("Names A");
        const b = await newCategory("Names B");
        const responses = await overlapped(
            "Category",
            () => put("categories", a, { name: "Names A", parentCategoryId: b }),
            () => put("categories", b, { name: "Names B", parentCategoryId: a }),
        );
        expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(responses.find((r) => r.status === 409)!.body.code).toBe("CATEGORY_LOOP");
    });
});

it("starts with names that are already repeated, reports them and keeps them", async () => {
    const category = await newCategory("names cafe");
    const repeat = await newProduct("NAMES CAFÉ");
    const before = await stored();
    const server = spawn(process.execPath, [path.join(__dirname, "../dist/src/index.js")], {
        env: { ...process.env, NODE_ENV: "dev", PORT: "5099" },
    });
    let output = "";
    server.stdout.on("data", (data) => (output += data));
    server.stderr.on("data", (data) => (output += data));
    try {
        const deadline = Date.now() + 15_000;
        while (!(/Server running/.test(output) && /products have the same/.test(output))) {
            if (Date.now() > deadline) throw new Error(`Not reported:\n${output}`);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(output).toContain(`"Names Café" (id ${top}), "names cafe" (id ${category})`);
        expect(output).toContain(`"Names Café" (id ${product}), "NAMES CAFÉ" (id ${repeat})`);
        const res = await request("http://127.0.0.1:5099").get("/api/categories");
        expect(res.status).toBe(200);
    } finally {
        server.kill();
    }
    expect(await stored()).toEqual(before);
}, 20_000);
