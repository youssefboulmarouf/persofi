// R1-29: deleting a brand, store or person never changes a past transaction or recurring payment.

import request from "supertest";
import { Prisma, PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
type Db = Prisma.TransactionClient;

const NAME = "Reference Test";
let accountId: number;
let ids: Record<Kind, number>;

type Kind = "brand" | "store" | "person";
const kinds: Kind[] = ["brand", "store", "person"];
const path = (kind: Kind, id = ids[kind]) => `/api/${kind}s/${id}`;
const code = (kind: Kind, what: string) => `${kind.toUpperCase()}_${what}`;

const cleanUp = async () => {
    const name = { startsWith: NAME };
    const mine = { notes: NAME };
    await prisma.transactionItem.deleteMany({ where: { transaction: mine } });
    await prisma.transaction.deleteMany({ where: mine });
    await prisma.recurringPayment.deleteMany({ where: { name } });
    await prisma.account.deleteMany({ where: { name } });
    await prisma.brand.deleteMany({ where: { name } });
    await prisma.store.deleteMany({ where: { name } });
    await prisma.person.deleteMany({ where: { name } });
};

beforeEach(async () => {
    await cleanUp();
    const account = { name: NAME, accountType: "Debit", currency: "CAD", active: true };
    accountId = (await prisma.account.create({ data: account })).id;
    const data = { name: NAME, active: true };
    ids = {
        brand: (await prisma.brand.create({ data: { ...data, url: "old.example" } })).id,
        store: (await prisma.store.create({ data: { ...data, url: "old.example" } })).id,
        person: (await prisma.person.create({ data })).id,
    };
});
afterAll(async () => {
    await cleanUp();
    await disconnectLockObserver();
    await prisma.$disconnect();
});

const transaction = (db: Db, uses: object, item: object, processed: boolean) =>
    db.transaction.create({
        data: {
            date: new Date("2030-01-15T00:00:00.000Z"),
            type: "Expense",
            processed,
            notes: NAME,
            ...uses,
            items: { create: { description: "Kept", quantity: 1, ...item } },
        },
    });
const recurring = (db: Db, uses: object) =>
    db.recurringPayment.create({
        data: {
            name: NAME,
            amount: 5,
            dayOfMonth: 1,
            startMonth: "2030-01",
            payAccountId: accountId,
            ...uses,
        },
    });

/** Everything that can use each of them. */
const uses: [Kind, string, string, (db: Db) => Promise<unknown>][] = [
    [
        "brand",
        "a processed item",
        "Brand",
        (db) => transaction(db, {}, { brandId: ids.brand }, true),
    ],
    ["brand", "a draft item", "Brand", (db) => transaction(db, {}, { brandId: ids.brand }, false)],
    [
        "store",
        "a processed transaction",
        "Store",
        (db) => transaction(db, { storeId: ids.store }, {}, true),
    ],
    ["store", "a draft", "Store", (db) => transaction(db, { storeId: ids.store }, {}, false)],
    ["store", "a recurring payment", "Store", (db) => recurring(db, { storeId: ids.store })],
    [
        "person",
        "a processed transaction",
        "Person",
        (db) => transaction(db, { personId: ids.person }, {}, true),
    ],
    ["person", "a draft", "Person", (db) => transaction(db, { personId: ids.person }, {}, false)],
    ["person", "a recurring payment", "Person", (db) => recurring(db, { personId: ids.person })],
];

const byId = { orderBy: { id: "asc" } } as const;
/** Everything a delete or a save could change. */
const stored = async () => ({
    brand: await prisma.brand.findMany(byId),
    store: await prisma.store.findMany(byId),
    person: await prisma.person.findMany(byId),
    transactions: await prisma.transaction.findMany(byId), // With their processed state.
    items: await prisma.transactionItem.findMany(byId),
    recurring: await prisma.recurringPayment.findMany(byId),
    balances: await prisma.balance.findMany(byId),
});

describe.each(uses)("a %s used by %s", (kind, _name, table, use) => {
    it("can't be deleted, and nothing changes", async () => {
        await use(prisma);
        const before = await stored();
        const res = await request(app).delete(path(kind));
        expect(res.status).toBe(409);
        expect(res.body.code).toBe(code(kind, "IN_USE"));
        expect(res.body.message).toMatch(/can't be deleted/);
        expect(await stored()).toEqual(before);
    });

    it("can't be deleted while that is being saved: the delete waits, then is refused", async () => {
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const saving = prisma.$transaction(
            async (tx) => {
                await use(tx);
                held();
                await released;
            },
            { timeout: 20_000 },
        );
        await holding;
        const deleting = request(app)
            .delete(path(kind))
            .then((r) => r);
        try {
            await waitForLockWait(table);
        } finally {
            release();
        }
        await saving;
        const res = await deleting;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe(code(kind, "IN_USE"));
        const { transactions, items, recurring: payments } = await stored();
        const column = `${kind}Id`;
        const references = [...transactions, ...items, ...payments].filter(
            (row) => (row as Record<string, unknown>)[column] === ids[kind],
        );
        expect(references).toHaveLength(1);
    });
});

describe.each(kinds)("a %s", (kind) => {
    const put = (body?: object, suffix = "") =>
        request(app)
            .put(path(kind) + suffix)
            .send(body);

    it("is deleted when nothing uses it, and nothing else changes", async () => {
        const before = await stored();
        expect((await request(app).delete(path(kind))).status).toBe(204);
        expect(await stored()).toEqual({
            ...before,
            [kind]: before[kind].filter((row) => row.id !== ids[kind]),
        });
    });

    // Another tab may have changed it since the dialog was loaded.
    it("is deactivated by changing only its flag", async () => {
        for (const [of, , , use] of uses) if (of === kind) await use(prisma);
        const before = await stored();
        const res = await put(undefined, "/deactivate");
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ id: ids[kind], name: NAME, active: false });
        expect(await stored()).toEqual({
            ...before,
            [kind]: before[kind].map((row) =>
                row.id === ids[kind] ? { ...row, active: false } : row,
            ),
        });
    });

    it("answers 404 when it doesn't exist", async () => {
        const missing = path(kind, 999_999_999);
        for (const res of [
            await request(app).delete(missing),
            await request(app).put(`${missing}/deactivate`),
        ]) {
            expect(res.status).toBe(404);
            expect(res.body.code).toBe("NOT_FOUND");
        }
    });

    it.each([undefined, null, " ", 5])("needs a name: %p is refused", async (name) => {
        const before = await stored();
        const body = { name, url: "", active: true };
        for (const res of [
            await request(app).post(`/api/${kind}s`).send(body),
            await put({ ...body, id: ids[kind] }),
        ]) {
            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "name" });
        }
        expect(await stored()).toEqual(before);
    });

    it("is saved without the name's outer spaces", async () => {
        const body = { url: "", active: true };
        const added = await request(app)
            .post(`/api/${kind}s`)
            .send({ ...body, name: ` ${NAME} 2 ` });
        expect(added.status).toBe(201);
        expect(added.body.name).toBe(`${NAME} 2`);
        const renamed = await put({ ...body, id: ids[kind], name: ` ${NAME} 3 ` });
        expect(renamed.status).toBe(200);
        expect(renamed.body.name).toBe(`${NAME} 3`);
    });
});

describe.each(["brand", "store"] as const)("a %s name", (kind) => {
    it.each([NAME, ` ${NAME.toLowerCase()} `])("can't be taken twice: %p", async (name) => {
        const other = { name: `${NAME} other`, url: "", active: true };
        const { id } = (await request(app).post(`/api/${kind}s`).send(other)).body;
        const before = await stored();
        for (const res of [
            await request(app)
                .post(`/api/${kind}s`)
                .send({ ...other, name }),
            await request(app)
                .put(path(kind, id))
                .send({ ...other, id, name }),
        ]) {
            expect(res.status).toBe(409);
            expect(res.body.code).toBe(code(kind, "EXISTS"));
            expect(res.body.message).toContain(`"${name.trim()}"`);
        }
        expect(await stored()).toEqual(before);
    });
});

it("lets two people have the same name", async () => {
    const res = await request(app).post("/api/persons").send({ name: NAME, active: true });
    expect(res.status).toBe(201);
});
