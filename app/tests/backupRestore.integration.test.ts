// Backup export → restore round-trip with operational data present (R1-07: idempotency records
// are excluded from backups and cleared by a restore).

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";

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
