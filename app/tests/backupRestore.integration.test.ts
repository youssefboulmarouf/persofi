// Backup export → restore round-trip with operational data present (R1-07: idempotency records
// are excluded from backups and cleared by a restore).

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { RESTORE_BODY_LIMIT_MB } from "../src/utilities/bodyParserErrors";

const prisma = new PrismaClient();
let accountId: number;

beforeAll(async () => {
    const account = await prisma.account.create({
        data: { name: "Backup Round Trip", accountType: "Debit", currency: "CAD", active: true },
    });
    accountId = account.id;
    const init = await prisma.transaction.create({
        data: {
            date: new Date(),
            type: "Init_Balance",
            processed: true,
            counterpartyAccountId: accountId,
            amount: 100,
        },
    });
    await prisma.balance.create({
        data: { accountId, transactionId: init.id, amount: 100, date: new Date() },
    });
});

afterAll(async () => {
    // Disconnect even if cleanup fails, so Jest can exit and report the failure.
    try {
        await prisma.balance.deleteMany({ where: { accountId } });
        await prisma.transactionItem.deleteMany({
            where: { transaction: { payAccountId: accountId } },
        });
        await prisma.transaction.deleteMany({
            where: { OR: [{ payAccountId: accountId }, { counterpartyAccountId: accountId }] },
        });
        await prisma.account.deleteMany({ where: { id: accountId } });
    } finally {
        await prisma.$disconnect();
    }
});

function withoutTimestamp(backup: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(backup).filter(([key]) => key !== "exportedAt"));
}

it("restores an export unchanged, without idempotency records", async () => {
    const keyed = await request(app)
        .post("/api/transactions/process")
        .set("Idempotency-Key", `backup-round-trip-${Date.now()}`)
        .send({
            date: new Date().toISOString(),
            type: "Expense",
            notes: "backed up",
            processed: false,
            payAccountId: accountId,
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: 12,
            taxTotal: 0,
            grandTotal: 12,
            amount: 0,
            items: [{ description: "line", quantity: 1, unitPrice: 12, lineTotal: 12 }],
        });
    expect(keyed.status).toBe(201);
    expect(await prisma.idempotencyRecord.count()).toBeGreaterThan(0);

    const exported = await request(app).get("/api/backup");
    expect(exported.status).toBe(200);
    expect(exported.body).not.toHaveProperty("idempotencyRecords");

    const restored = await request(app).post("/api/backup/restore").send(exported.body);
    expect(restored.status).toBe(200);

    const reexported = await request(app).get("/api/backup");
    expect(withoutTimestamp(reexported.body)).toEqual(withoutTimestamp(exported.body));
    expect(await prisma.idempotencyRecord.count()).toBe(0);
    expect(
        (await prisma.transaction.findUniqueOrThrow({ where: { id: keyed.body.id } })).processed,
    ).toBe(true);
});

it("round-trips recurring payments, and restores a backup made before they existed (R1-23)", async () => {
    const created = await request(app).post("/api/recurring-payments").send({
        name: "Backed up membership",
        amount: 9.99,
        dayOfMonth: 31,
        startMonth: "2031-01",
        payAccountId: accountId,
        notes: "note",
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const today = "2031-02-28";
    const listed = await request(app).get("/api/recurring-payments/due").query({ today });
    const { revision } = listed.body[0];
    const added = await request(app)
        .post("/api/recurring-payments/due/drafts")
        .set("Idempotency-Key", `backup-recurring-${Date.now()}`)
        .send({
            today,
            payments: [{ recurringPaymentId: id, month: "2031-01", amount: 9.99, revision }],
        });
    expect(added.status).toBe(201);
    const skipped = await request(app)
        .put(`/api/recurring-payments/${id}/skips/2031-02`)
        .send({ today });
    expect(skipped.status).toBe(204);

    const exported = (await request(app).get("/api/backup")).body;
    expect(exported.recurringPayments).toHaveLength(1);
    expect(exported.recurringPaymentOccurrences).toHaveLength(2);
    expect((await request(app).post("/api/backup/restore").send(exported)).status).toBe(200);
    const reexported = (await request(app).get("/api/backup")).body;
    expect(withoutTimestamp(reexported)).toEqual(withoutTimestamp(exported));

    const { recurringPayments, recurringPaymentOccurrences, ...older } = exported;
    expect(recurringPayments && recurringPaymentOccurrences).toBeTruthy();
    expect((await request(app).post("/api/backup/restore").send(older)).status).toBe(200);
    const afterOlder = (await request(app).get("/api/backup")).body;
    expect(withoutTimestamp(afterOlder)).toEqual({
        ...withoutTimestamp(older),
        recurringPayments: [],
        recurringPaymentOccurrences: [],
    });
});

describe("backup size and atomicity", () => {
    async function exportBackup() {
        const res = await request(app).get("/api/backup");
        expect(res.status).toBe(200);
        return res.body;
    }

    it("restores a backup larger than 100 KB unchanged", async () => {
        // A year of purchases: 400 drafts with two items each, dates pinned.
        const start = Date.UTC(2030, 0, 1);
        await prisma.transaction.createMany({
            data: Array.from({ length: 400 }, (_, i) => ({
                date: new Date(start + i * 86_400_000),
                type: "Expense",
                processed: false,
                payAccountId: accountId,
                subtotal: 20,
                taxTotal: 0,
                grandTotal: 20,
                notes: `Bulk purchase ${i}`,
            })),
        });
        const bulk = await prisma.transaction.findMany({
            where: { payAccountId: accountId, notes: { startsWith: "Bulk purchase" } },
            select: { id: true },
        });
        expect(bulk).toHaveLength(400);
        await prisma.transactionItem.createMany({
            data: bulk.flatMap(({ id }) => [
                {
                    transactionId: id,
                    description: "Bread",
                    quantity: 1,
                    unitPrice: 8,
                    lineTotal: 8,
                },
                {
                    transactionId: id,
                    description: "Milk",
                    quantity: 2,
                    unitPrice: 6,
                    lineTotal: 12,
                },
            ]),
        });

        const exported = await exportBackup();
        const size = Buffer.byteLength(JSON.stringify(exported));
        expect(size).toBeGreaterThan(150 * 1024);

        const restored = await request(app).post("/api/backup/restore").send(exported);
        expect(restored.status).toBe(200);
        expect(withoutTimestamp(await exportBackup())).toEqual(withoutTimestamp(exported));
    });

    it("keeps the 100 KB limit on other routes, with a readable error and nothing written", async () => {
        const before = await prisma.account.count();
        const res = await request(app)
            .post("/api/accounts")
            .send({
                name: "x".repeat(150 * 1024),
                accountType: "Debit",
                currency: "CAD",
                active: true,
            });

        expect(res.status).toBe(413);
        expect(res.body.code).toBe("PAYLOAD_TOO_LARGE");
        expect(await prisma.account.count()).toBe(before);
    });

    it("refuses a backup over the restore limit in plain words and changes nothing", async () => {
        const exported = await exportBackup();
        const tooLarge = JSON.stringify({
            ...exported,
            padding: "x".repeat(RESTORE_BODY_LIMIT_MB * 1024 * 1024),
        });

        const res = await request(app)
            .post("/api/backup/restore")
            .set("Content-Type", "application/json")
            .send(tooLarge);

        expect(res.status).toBe(413);
        expect(res.body.code).toBe("PAYLOAD_TOO_LARGE");
        expect(res.body.message).toBe(
            `This backup file is too large to restore. The limit is ${RESTORE_BODY_LIMIT_MB} MB. Nothing was changed.`,
        );
        expect(withoutTimestamp(await exportBackup())).toEqual(withoutTimestamp(exported));
    });

    it("leaves the data unchanged when a restore fails halfway", async () => {
        // An idempotency record is deleted first in a restore; it must survive the rollback too.
        const keyed = await request(app)
            .post("/api/transactions/process")
            .set("Idempotency-Key", `backup-rollback-${Date.now()}`)
            .send({
                date: "2031-06-01T00:00:00.000Z",
                type: "Expense",
                notes: "before failed restore",
                processed: false,
                payAccountId: accountId,
                counterpartyAccountId: null,
                storeId: null,
                personId: null,
                refundOfId: null,
                subtotal: 5,
                taxTotal: 0,
                grandTotal: 5,
                amount: 0,
                items: [],
            });
        expect(keyed.status).toBe(201);
        const idempotencyRecords = await prisma.idempotencyRecord.count();
        expect(idempotencyRecords).toBeGreaterThan(0);

        const exported = await exportBackup();
        expect(exported.transactions.length).toBeGreaterThan(400);
        expect(exported.transactionItems.length).toBeGreaterThan(0);

        // Every table is deleted and categories through transactions are inserted before this
        // item fails on its foreign key.
        const broken = {
            ...exported,
            transactionItems: [
                ...exported.transactionItems,
                { ...exported.transactionItems[0], id: 999_999_999, transactionId: 999_999_999 },
            ],
        };
        const res = await request(app).post("/api/backup/restore").send(broken);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("INVALID_BACKUP");
        expect(res.body.message).toBe(
            "This backup file doesn't match the database, so it wasn't restored. Nothing was changed.",
        );
        expect(withoutTimestamp(await exportBackup())).toEqual(withoutTimestamp(exported));
        expect(await prisma.idempotencyRecord.count()).toBe(idempotencyRecords);
    });
});

describe("incomplete backups (R1-23-F6)", () => {
    const REQUIRED = [
        "accounts",
        "balances",
        "stores",
        "persons",
        "brands",
        "categories",
        "products",
        "variants",
        "productVariantBrands",
        "transactions",
        "transactionItems",
    ];
    const RECURRING = ["recurringPayments", "recurringPaymentOccurrences"];
    type Backup = Record<string, unknown>;

    const read = async (): Promise<Backup> => (await request(app).get("/api/backup")).body;
    const restore = (body: object) => request(app).post("/api/backup/restore").send(body);
    const without = (backup: Backup, ...names: string[]) =>
        Object.fromEntries(Object.entries(backup).filter(([name]) => !names.includes(name)));

    beforeAll(async () => {
        // Something in the tables a restore empties first, including an idempotency record.
        const keyed = await request(app)
            .post("/api/transactions/process")
            .set("Idempotency-Key", `backup-incomplete-${Date.now()}`)
            .send({
                date: "2031-07-01T00:00:00.000Z",
                type: "Expense",
                notes: "before an incomplete restore",
                processed: false,
                payAccountId: accountId,
                counterpartyAccountId: null,
                storeId: null,
                personId: null,
                refundOfId: null,
                subtotal: 5,
                taxTotal: 0,
                grandTotal: 5,
                amount: 0,
                items: [{ description: "line", quantity: 1, unitPrice: 5, lineTotal: 5 }],
            });
        expect(keyed.status).toBe(201);
        const recurring = await request(app).post("/api/recurring-payments").send({
            name: "Kept membership",
            amount: 9.99,
            dayOfMonth: 1,
            startMonth: "2031-01",
            payAccountId: accountId,
        });
        expect(recurring.status).toBe(201);
    });

    afterAll(async () => {
        await prisma.recurringPayment.deleteMany({ where: { payAccountId: accountId } });
    });

    async function expectRefused(change: (backup: Backup) => object) {
        const before = await read();
        const records = await prisma.idempotencyRecord.findMany();
        expect(records.length).toBeGreaterThan(0);

        const res = await restore(change(before));
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("INVALID_BACKUP");
        expect(res.body.message).toContain("Nothing was changed.");
        expect(withoutTimestamp(await read())).toEqual(withoutTimestamp(before));
        expect(await prisma.idempotencyRecord.findMany()).toEqual(records);
        return res.body.message as string;
    }

    it("refuses a file with only a version", async () => {
        const message = await expectRefused(() => ({ version: 1 }));
        REQUIRED.forEach((name) => expect(message).toContain(name));
    });

    it.each([
        ["an empty object", {}],
        ["a list", []],
        ["another version", { version: 2 }],
    ])("refuses %s", async (_name, body) => {
        await expectRefused((backup) =>
            "version" in body ? { ...backup, ...body } : (body as object),
        );
    });

    it.each(REQUIRED)("refuses a file without %s", async (name) => {
        expect(await expectRefused((backup) => without(backup, name))).toContain(name);
    });

    it.each([...REQUIRED, ...RECURRING])("refuses %s when it isn't a list", async (name) => {
        for (const value of [null, {}, "x", 0]) {
            const message = await expectRefused((backup) => ({ ...backup, [name]: value }));
            expect(message).toContain(name);
        }
    });

    it.each(RECURRING)(
        "refuses a file with only the other recurring list, not %s",
        async (name) => {
            expect(await expectRefused((backup) => without(backup, name))).toContain(name);
        },
    );

    it("refuses a list whose rows aren't records", async () => {
        await expectRefused((backup) => ({ ...backup, stores: [null] }));
    });

    it("restores a backup from before recurring payments, and one of an empty database", async () => {
        const original = await read();
        try {
            const legacy = without(original, ...RECURRING);
            expect((await restore(legacy)).status).toBe(200);
            const none = { recurringPayments: [], recurringPaymentOccurrences: [] };
            expect(withoutTimestamp(await read())).toEqual({
                ...withoutTimestamp(legacy),
                ...none,
            });

            const lists = [...REQUIRED, ...RECURRING].map((name) => [name, []]);
            const empty = { version: 1, ...Object.fromEntries(lists) };
            expect((await restore(empty)).status).toBe(200);
            expect(withoutTimestamp(await read())).toEqual(empty);
        } finally {
            // The seeded reference data belongs to the other test files too.
            expect((await restore(original)).status).toBe(200);
        }
        expect(withoutTimestamp(await read())).toEqual(withoutTimestamp(original));
    });
});
