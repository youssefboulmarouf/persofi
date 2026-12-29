// R1-27 review: the first categories, in a database of their own that has none. The other tests
// share one with seeded categories.

import { execFileSync } from "child_process";
import path from "path";
import type { Express } from "express";
import request from "supertest";
import { PrismaClient } from "@prisma/client";

const serverUrl = process.env.TEST_OBSERVER_DATABASE_URL ?? process.env.DATABASE_URL!;
const name = `persofi_empty_${process.pid}_${Date.now()}`;
const url = new URL(serverUrl);
url.pathname = `/${name}`;

const server = new PrismaClient({ datasources: { db: { url: serverUrl } } });
const prisma = new PrismaClient({ datasources: { db: { url: url.href } } });
let app: Express;
let overlapped: typeof import("./support/overlap").overlapped;
let disconnect: () => Promise<unknown>;

beforeAll(async () => {
    await server.$executeRawUnsafe(`CREATE DATABASE \`${name}\``);
    // The app and the lock observer connect to what these say when they are loaded.
    process.env.DATABASE_URL = url.href;
    process.env.TEST_OBSERVER_DATABASE_URL = url.href;
    // Passed on explicitly: Jest's process.env is a copy that child processes don't inherit.
    execFileSync("npx", ["prisma", "migrate", "deploy"], {
        cwd: path.join(__dirname, ".."),
        env: { ...process.env, DATABASE_URL: url.href },
    });
    app = (await import("../src/index")).app;
    ({ overlapped } = await import("./support/overlap"));
    const { disconnectPrisma } = await import("../src/utilities/prisma");
    const { disconnectLockObserver } = await import("./support/lockWaits");
    disconnect = () => Promise.all([disconnectPrisma(), disconnectLockObserver()]);
}, 60_000);
beforeEach(async () => {
    // Empties the table and starts its ids at 1 again. One transaction, so that all three run on
    // the same connection.
    await prisma.$transaction([
        prisma.$executeRaw`SET FOREIGN_KEY_CHECKS = 0`,
        prisma.$executeRaw`TRUNCATE TABLE Category`,
        prisma.$executeRaw`SET FOREIGN_KEY_CHECKS = 1`,
    ]);
});
afterAll(async () => {
    await disconnect?.();
    await prisma.$disconnect();
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${name}\``);
    await server.$disconnect();
});

const add = (body: object) =>
    request(app)
        .post("/api/categories")
        .send({ active: true, ...body });

it("refuses a first category whose parent is the id it would get", async () => {
    const res = await add({ name: "Self", parentCategoryId: 1 });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "parentCategoryId" });
    expect(await prisma.category.count()).toBe(0);

    // That id really was the next one.
    const first = await add({ name: "First" });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ id: 1, parentCategoryId: null });
    expect((await add({ name: "Self", parentCategoryId: 2 })).status).toBe(400);
    const child = await add({ name: "Child", parentCategoryId: 1 });
    expect(child.status).toBe(201);
    expect(child.body).toMatchObject({ id: 2, parentCategoryId: 1 });
});

it("can't add the same first category twice at the same time", async () => {
    const twin = () => add({ name: "Twin" });
    const responses = await overlapped(prisma, "Category", 0, twin, twin);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(["CATEGORY_EXISTS", "POSTING_CONFLICT"]).toContain(
        responses.find((r) => r.status === 409)!.body.code,
    );
    expect(await prisma.category.count()).toBe(1);
});
