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
