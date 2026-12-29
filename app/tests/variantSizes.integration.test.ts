// R1-26: sizes are stored exactly as entered, or refused.

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { parseVariant } from "../prisma/importCatalog";

const prisma = new PrismaClient();
let productId: number;
let existing: { id: number; description: string | null };

beforeEach(async () => {
    const category = await prisma.category.findFirstOrThrow({ where: { name: "Fruits" } });
    const product = await prisma.product.create({
        data: {
            name: "Size Test",
            active: true,
            categoryId: category.id,
            // The rounded size a 355 mL can got before.
            variants: {
                create: { unitSize: "0.36", unitType: "L", description: "Can", active: true },
            },
        },
        include: { variants: true },
    });
    productId = product.id;
    existing = product.variants[0];
});
afterEach(async () => {
    await prisma.productVariant.deleteMany({ where: { productId } });
    await prisma.product.delete({ where: { id: productId } });
});
afterAll(() => prisma.$disconnect());

const stored = () => prisma.productVariant.findMany({ orderBy: { id: "asc" } });
const body = (unitSize: unknown, unitType: unknown) => ({
    productId,
    unitSize,
    unitType,
    description: "Size",
    active: true,
});
const add = (unitSize: unknown, unitType: unknown) =>
    request(app).post("/api/variants").send(body(unitSize, unitType));
const edit = (unitSize: unknown, unitType: unknown) =>
    request(app)
        .put(`/api/variants/${existing.id}`)
        .send({ ...body(unitSize, unitType), id: existing.id });

it.each([
    [355, "mL"],
    [454, "g"],
    [0.01, "Kg"],
    [1.89, "L"],
    [99999999.99, "g"],
])("stores %s %s exactly, added or edited, and leaves the others alone", async (size, unit) => {
    const before = await stored();
    const added = await add(size, unit);
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ unitSize: size, unitType: unit });
    const [saved, ...others] = (await stored()).reverse();
    expect(`${saved.unitSize} ${saved.unitType}`).toBe(`${size} ${unit}`);
    expect(others.reverse()).toEqual(before);

    await prisma.productVariant.delete({ where: { id: saved.id } });
    const edited = await edit(size, unit);
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ unitSize: size, unitType: unit });
});

it.each([
    ["more than two decimals", 0.355, "L", "unitSize", /two decimals/],
    ["a third decimal on a large size", 12345.678, "g", "unitSize", /two decimals/],
    ["zero", 0, "g", "unitSize", /above zero/],
    ["a negative size", -1, "g", "unitSize", /above zero/],
    ["a missing size", null, "g", "unitSize", /above zero/],
    ["text", "a lot", "g", "unitSize", /above zero/],
    ["a size the column can't hold", 100000000, "g", "unitSize", /too large/],
    // What Number() would have accepted (review F1).
    ["true", true, "g", "unitSize", /a number/],
    ["a list", [355], "g", "unitSize", /a number/],
    ["an object", { size: 355 }, "g", "unitSize", /a number/],
    ["an empty text", "", "g", "unitSize", /a number/],
    ["a hexadecimal text", "0x10", "g", "unitSize", /a number/],
    ["an exponent text", "1e2", "g", "unitSize", /a number/],
    ["a text with spaces", " 355 ", "g", "unitSize", /a number/],
    ["a text more precise than a number", "1.00000000000000001", "g", "unitSize", /two decimals/],
    ["a text just above the limit", "99999999.990000001", "g", "unitSize", /too large/],
    ["an unknown unit", 1, "oz", "unitType", /Unknown unit "oz"/],
])("refuses %s and writes nothing", async (_name, size, unit, field, message) => {
    const before = await stored();
    for (const res of [await add(size, unit), await edit(size, unit)]) {
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field });
        expect(res.body.message).toMatch(message);
    }
    expect(await stored()).toEqual(before);
});

it("accepts a size sent as plain text", async () => {
    const res = await add("1.50", "L");
    expect(res.status).toBe(201);
    expect(res.body.unitSize).toBe(1.5);
});

it("keeps a size stored earlier when only its description changes", async () => {
    const res = await request(app)
        .put(`/api/variants/${existing.id}`)
        .send({ ...body(0.36, "L"), id: existing.id, description: "Newer" });
    expect(res.status).toBe(200);
    const after = await prisma.productVariant.findUniqueOrThrow({ where: { id: existing.id } });
    expect(after).toEqual({ ...existing, description: "Newer" });
});

it("lets the catalog import use the same units", () => {
    expect(parseVariant("355 mL Can")).toMatchObject({ unitType: "mL", description: "Can" });
    expect(parseVariant("454 g Pack")).toMatchObject({ unitType: "g" });
});

it("refuses in the catalog import what the server refuses (review F2)", () => {
    expect(String(parseVariant("99999999.99 g Bag").unitSize)).toBe("99999999.99");
    expect(() => parseVariant("100000000 g Bag")).toThrow(/"100000000 g Bag".*too large/);
    expect(() => parseVariant("0.355 L Can")).toThrow(/two decimals/);
    expect(() => parseVariant("0x10 g Bag")).toThrow(/a number/);
});
