// R1-30: a new entry is active or not as submitted.

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";

const prisma = new PrismaClient();
const NAME = "Active Test";
let categoryId: number;
let productId: number;

const cleanUp = async () => {
    const name = { startsWith: NAME };
    await prisma.productVariant.deleteMany({ where: { product: { name } } });
    await prisma.product.deleteMany({ where: { name } });
    await prisma.category.deleteMany({ where: { name } });
    await prisma.brand.deleteMany({ where: { name } });
    await prisma.store.deleteMany({ where: { name } });
    await prisma.person.deleteMany({ where: { name } });
};
beforeEach(async () => {
    await cleanUp();
    const data = { name: `${NAME} parent`, active: true };
    categoryId = (await prisma.category.create({ data })).id;
    productId = (await prisma.product.create({ data: { ...data, categoryId } })).id;
});
afterAll(async () => {
    await cleanUp();
    await prisma.$disconnect();
});

type Row = { id: number; active: boolean };
const kinds: [string, () => object, () => Promise<Row[]>][] = [
    ["brands", () => ({ name: NAME, url: "" }), () => prisma.brand.findMany()],
    ["stores", () => ({ name: NAME, url: "" }), () => prisma.store.findMany()],
    ["persons", () => ({ name: NAME }), () => prisma.person.findMany()],
    ["categories", () => ({ name: NAME }), () => prisma.category.findMany()],
    ["products", () => ({ name: NAME, categoryId }), () => prisma.product.findMany()],
    [
        "variants",
        () => ({ productId, unitSize: 1, unitType: "Kg", description: "Loose" }),
        () => prisma.productVariant.findMany(),
    ],
];

describe.each(kinds)("POST /api/%s", (path, body, stored) => {
    const add = (active: unknown) =>
        request(app)
            .post(`/api/${path}`)
            .send({ ...body(), active });

    it.each([
        ["true", true, true],
        ["false", false, false],
        ["nothing", undefined, true],
    ])("with active %s stores %s", async (_name, sent, expected) => {
        const before = await stored();
        const res = await add(sent);
        expect(res.status).toBe(201);
        expect(res.body.active).toBe(expected);
        const added = (await stored()).filter((row) => !before.some((b) => b.id === row.id));
        expect(added).toEqual([expect.objectContaining({ id: res.body.id, active: expected })]);
    });

    it.each([null, "false", 0, []])("refuses active %p and writes nothing", async (sent) => {
        const before = await stored();
        const res = await add(sent);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "active" });
        expect(await stored()).toEqual(before);
    });
});
