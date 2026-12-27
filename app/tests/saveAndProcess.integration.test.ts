// Integration tests for Save & Process and the Idempotency-Key contract (R1-07, R1-09-A).

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { BalanceService } from "../src/balance/BalanceService";
import { TransactionProcessorService } from "../src/transaction/TransactionProcessorService";
import * as idempotency from "../src/transaction/Idempotency";
import * as refundRules from "../src/transaction/RefundRules";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
const accountIds: number[] = [];
const HEADER = "Idempotency-Key";
let keySequence = 0;
// Fixed dates: every posting is after every starting balance whenever the suite runs, so the
// back-dating rule (POSTING_MATRIX.md §7) never rejects them.
const INIT_DATE = new Date("2030-01-01T00:00:00.000Z");
const POST_DATE = "2030-01-15T00:00:00.000Z";

function newKey(label: string): string {
    return `${label}-${Date.now()}-${keySequence++}`;
}

async function makeAccount(name: string, accountType: "Debit" | "Credit"): Promise<number> {
    const account = await prisma.account.create({
        data: { name, accountType, currency: "CAD", active: true },
    });
    accountIds.push(account.id);
    const init = await prisma.transaction.create({
        data: {
            date: INIT_DATE,
            type: "Init_Balance",
            processed: true,
            counterpartyAccountId: account.id,
            amount: 1000,
        },
    });
    await prisma.balance.create({
        data: { accountId: account.id, transactionId: init.id, amount: 1000, date: INIT_DATE },
    });
    return account.id;
}

function expenseBody(payAccountId: number, grandTotal: number | string, overrides: object = {}) {
    return {
        date: POST_DATE,
        type: "Expense",
        notes: "save and process",
        processed: false,
        payAccountId,
        counterpartyAccountId: null,
        storeId: null,
        personId: null,
        refundOfId: null,
        subtotal: grandTotal,
        taxTotal: 0,
        grandTotal,
        amount: 0,
        items: [],
        ...overrides,
    };
}

function refundBody(refundOfId: number, counterpartyAccountId: number, grandTotal: number) {
    return {
        ...expenseBody(0, grandTotal),
        type: "Refund",
        payAccountId: null,
        counterpartyAccountId,
        refundOfId,
    };
}

const twoItems = [
    { description: "first", quantity: 1, unitPrice: 4, lineTotal: 4 },
    { description: "second", quantity: 2, unitPrice: 3, lineTotal: 6 },
];

async function latest(accountId: number): Promise<string> {
    const row = await prisma.balance.findFirstOrThrow({
        where: { accountId },
        orderBy: { id: "desc" },
    });
    return row.amount!.toFixed(2);
}

async function counts() {
    const [transactions, items, balances, records] = await Promise.all([
        prisma.transaction.count(),
        prisma.transactionItem.count(),
        prisma.balance.count(),
        prisma.idempotencyRecord.count(),
    ]);
    return { transactions, items, balances, records };
}

async function draft(payAccountId: number, grandTotal: number, overrides: object = {}) {
    const res = await request(app)
        .post("/api/transactions")
        .send(expenseBody(payAccountId, grandTotal, overrides));
    expect(res.status).toBe(201);
    return res.body.id as number;
}

async function storedDraft(id: number) {
    const row = await prisma.transaction.findUniqueOrThrow({
        where: { id },
        include: { items: { orderBy: { id: "asc" } } },
    });
    return {
        processed: row.processed,
        notes: row.notes,
        payAccountId: row.payAccountId,
        grandTotal: row.grandTotal!.toFixed(2),
        items: row.items.map((item) => [item.description, item.lineTotal!.toFixed(2)]),
    };
}

/** Pauses the next posting after its locks are held; see processingConcurrency tests. */
function holdFirstPosting() {
    let release!: () => void;
    let held!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const holding = new Promise<void>((resolve) => (held = resolve));
    const realProcess = TransactionProcessorService.prototype.process;
    jest.spyOn(TransactionProcessorService.prototype, "process").mockImplementationOnce(
        async function (this: TransactionProcessorService, ...args) {
            held();
            await released;
            return realProcess.apply(this, args);
        },
    );
    return { holding, release };
}

/** Holds a row lock on an account from a separate connection until `release` is called. */
async function holdAccountLock(accountId: number) {
    let release!: () => void;
    let locked!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const lockedPromise = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(
        async (tx) => {
            await tx.$queryRaw`SELECT id FROM Account WHERE id = ${accountId} FOR UPDATE`;
            locked();
            await released;
        },
        { timeout: 15000 },
    );
    await lockedPromise;
    return {
        release: async () => {
            release();
            await holder;
        },
    };
}

let debit: number;
let otherDebit: number;
let credit: number;

beforeAll(async () => {
    debit = await makeAccount("Save Process Debit", "Debit");
    otherDebit = await makeAccount("Save Process Other Debit", "Debit");
    credit = await makeAccount("Save Process Credit", "Credit");
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    // Disconnect even if cleanup fails, so Jest can exit and report the failure.
    try {
        await prisma.balance.deleteMany({ where: { accountId: { in: accountIds } } });
        const owned = {
            OR: [
                { payAccountId: { in: accountIds } },
                { counterpartyAccountId: { in: accountIds } },
            ],
        };
        await prisma.transactionItem.deleteMany({ where: { transaction: owned } });
        // Refunds reference their originals; idempotency records cascade with their transactions.
        await prisma.transaction.deleteMany({ where: { ...owned, type: "Refund" } });
        await prisma.transaction.deleteMany({ where: owned });
        await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    } finally {
        await disconnectLockObserver();
        await prisma.$disconnect();
    }
});

describe("POST /api/transactions/process (create and process)", () => {
    it("inserts and posts in one request, and replays the same key without writing", async () => {
        const key = newKey("create-process");
        const before = Number(await latest(debit));

        const first = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 12.5));
        expect(first.status).toBe(201);
        expect(first.body.processed).toBe(true);
        expect(first.headers["idempotent-replayed"]).toBeUndefined();
        const afterFirst = await counts();

        const replay = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 12.5));
        expect(replay.status).toBe(200);
        expect(replay.headers["idempotent-replayed"]).toBe("true");
        expect(replay.body).toEqual(first.body);
        expect(await counts()).toEqual(afterFirst);
        expect(await prisma.balance.count({ where: { transactionId: first.body.id } })).toBe(1);
        expect(await latest(debit)).toBe((before - 12.5).toFixed(2));
    });

    it("replays an equivalent request but rejects one with reordered items", async () => {
        const key = newKey("canonical");
        const first = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 10, { items: twoItems }));
        expect(first.status).toBe(201);

        // Same values: money as strings, JSON keys in another order.
        const reordered = Object.fromEntries(
            Object.entries(expenseBody(debit, "10.00", { items: twoItems })).reverse(),
        );
        const equivalent = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(reordered);
        expect(equivalent.status).toBe(200);
        expect(equivalent.body.id).toBe(first.body.id);

        const before = await counts();
        const swapped = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 10, { items: [...twoItems].reverse() }));
        expect(swapped.status).toBe(409);
        expect(swapped.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        expect(await counts()).toEqual(before);
    });

    it("rejects the same key with a changed amount or another operation and writes nothing", async () => {
        const key = newKey("reuse");
        const first = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 7));
        expect(first.status).toBe(201);
        const before = await counts();
        const record = await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } });
        const stored = await storedDraft(first.body.id);

        for (const attempt of [
            request(app)
                .post("/api/transactions/process")
                .set(HEADER, key)
                .send(expenseBody(debit, 8)),
            request(app).post("/api/transactions").set(HEADER, key).send(expenseBody(debit, 7)),
        ]) {
            const res = await attempt;
            expect(res.status).toBe(409);
            expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        }
        expect(await counts()).toEqual(before);
        expect(await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } })).toEqual(
            record,
        );
        expect(await storedDraft(first.body.id)).toEqual(stored);
    });

    // Unlike an add of recurring payments (R1-23-F8), whose key outlives its drafts.
    it("forgets a keyed draft's key when the draft is deleted", async () => {
        const key = newKey("deleted");
        const save = () =>
            request(app).post("/api/transactions").set(HEADER, key).send(expenseBody(debit, 6));
        const first = await save();
        expect(first.status).toBe(201);
        expect(await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } })).toMatchObject({
            transactionId: first.body.id,
            transactionIds: null,
        });
        const deleted = await request(app).delete(`/api/transactions/${first.body.id}`);
        expect(deleted.status).toBe(204);
        expect(await prisma.idempotencyRecord.findUnique({ where: { key } })).toBeNull();
        const again = await save();
        expect(again.status).toBe(201);
        expect(again.body.id).not.toBe(first.body.id);
    });

    it.each([
        ["a missing key", undefined, /required/],
        ["a 65-character key", "k".repeat(65), /1-64 characters/],
        ["a key with spaces", "has space", /1-64 characters/],
    ])("rejects %s with 400 and writes nothing", async (_label, key, message) => {
        const before = await counts();
        const call = request(app).post("/api/transactions/process");
        const res = await (key === undefined ? call : call.set(HEADER, key)).send(
            expenseBody(debit, 5),
        );
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_ERROR");
        expect(res.body.field).toBe(HEADER);
        expect(res.body.message).toMatch(message);
        expect(await counts()).toEqual(before);
    });

    it("does not consume the key on a validation failure", async () => {
        const key = newKey("validation");
        const before = await counts();
        const invalid = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 5, { grandTotal: 6 }));
        expect(invalid.status).toBe(400);
        expect(invalid.body.field).toBe("grandTotal");
        expect(await counts()).toEqual(before);

        const corrected = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 5));
        expect(corrected.status).toBe(201);
    });

    it("does not consume the key on a posting-rule failure", async () => {
        const key = newKey("posting-rule");
        const income = { ...expenseBody(0, 0), type: "Income", payAccountId: null, amount: 20 };
        const before = await counts();
        const rejected = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send({ ...income, counterpartyAccountId: credit });
        expect(rejected.status).toBe(400);
        expect(rejected.body.code).toBe("ACCOUNT_TYPE_NOT_ALLOWED");
        expect(await counts()).toEqual(before);

        const corrected = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send({ ...income, counterpartyAccountId: debit });
        expect(corrected.status).toBe(201);
    });

    it("leaves nothing behind when a balance write fails, and the key still works", async () => {
        const key = newKey("injected");
        const before = await counts();
        jest.spyOn(BalanceService.prototype, "updateAccountBalance").mockRejectedValueOnce(
            new Error("injected balance failure"),
        );
        const failed = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 9, { items: twoItems.slice(0, 1) }));
        expect(failed.status).toBe(500);
        expect(await counts()).toEqual(before);

        const retried = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 9, { items: twoItems.slice(0, 1) }));
        expect(retried.status).toBe(201);
    });

    it("does not consume the key on a lock conflict, so a retry with it succeeds", async () => {
        const key = newKey("lock-conflict");
        const before = await counts();
        const lock = await holdAccountLock(debit);
        let conflict;
        try {
            conflict = await request(app)
                .post("/api/transactions/process")
                .set(HEADER, key)
                .send(expenseBody(debit, 3));
        } finally {
            await lock.release();
        }
        expect(conflict.status).toBe(409);
        expect(conflict.body.code).toBe("POSTING_CONFLICT");
        expect(await counts()).toEqual(before);

        const retried = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(debit, 3));
        expect(retried.status).toBe(201);
    }, 20000);

    it("answers a concurrent request with the same key by replaying the first", async () => {
        const key = newKey("concurrent");
        const before = await counts();
        const held = holdFirstPosting();
        const send = () =>
            request(app)
                .post("/api/transactions/process")
                .set(HEADER, key)
                .send(expenseBody(debit, 4))
                .then((res) => res);

        const first = send();
        await held.holding;
        const second = send();
        try {
            await waitForLockWait("Account");
        } finally {
            held.release();
        }

        const [winner, loser] = await Promise.all([first, second]);
        expect(winner.status).toBe(201);
        expect(loser.status).toBe(200);
        expect(loser.headers["idempotent-replayed"]).toBe("true");
        expect(loser.body.id).toBe(winner.body.id);
        const after = await counts();
        expect(after.transactions).toBe(before.transactions + 1);
        expect(after.balances).toBe(before.balances + 1);
        expect(after.records).toBe(before.records + 1);
    });
});

describe("POST /api/transactions (draft) with a key", () => {
    it("works without a key and replays with one", async () => {
        const unkeyed = await request(app).post("/api/transactions").send(expenseBody(debit, 2));
        expect(unkeyed.status).toBe(201);

        const key = newKey("draft");
        const first = await request(app)
            .post("/api/transactions")
            .set(HEADER, key)
            .send(expenseBody(debit, 2));
        expect(first.status).toBe(201);
        const before = await counts();
        const replay = await request(app)
            .post("/api/transactions")
            .set(HEADER, key)
            .send(expenseBody(debit, 2));
        expect(replay.status).toBe(200);
        expect(replay.body.id).toBe(first.body.id);
        expect(await counts()).toEqual(before);
    });

    it("rolls back the loser of a same-key race on the unique key and replays the winner", async () => {
        const key = newKey("draft-race");
        const before = await counts();
        let release!: () => void;
        let recorded!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const recordedPromise = new Promise<void>((resolve) => (recorded = resolve));
        const realRecord = idempotency.recordIdempotency;
        jest.spyOn(idempotency, "recordIdempotency").mockImplementationOnce(async (...args) => {
            await realRecord(...args);
            recorded();
            await released;
        });
        const send = () =>
            request(app)
                .post("/api/transactions")
                .set(HEADER, key)
                .send(expenseBody(debit, 6))
                .then((res) => res);

        const first = send();
        await recordedPromise;
        // The second inserts its own draft, then blocks on the first's uncommitted key.
        const second = send();
        try {
            await waitForLockWait("IdempotencyRecord");
        } finally {
            release();
        }

        const [winner, loser] = await Promise.all([first, second]);
        expect(winner.status).toBe(201);
        expect(loser.status).toBe(200);
        expect(loser.body.id).toBe(winner.body.id);
        const after = await counts();
        expect(after.transactions).toBe(before.transactions + 1);
        expect(after.records).toBe(before.records + 1);
    });
});

describe("PUT /api/transactions/:id/process (update and process)", () => {
    it("replaces and posts the draft, and replays the same key", async () => {
        const id = await draft(debit, 5);
        const before = Number(await latest(debit));
        const key = newKey("update-process");
        const body = { ...expenseBody(debit, 8, { notes: "final" }), id };

        const first = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send(body);
        expect(first.status).toBe(200);
        expect(first.body).toMatchObject({ id, processed: true, grandTotal: 8, notes: "final" });
        const afterFirst = await counts();

        const replay = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send(body);
        expect(replay.status).toBe(200);
        expect(replay.headers["idempotent-replayed"]).toBe("true");
        expect(await counts()).toEqual(afterFirst);
        expect(await latest(debit)).toBe((before - 8).toFixed(2));
    });

    it("keeps the draft's previous fields and items when posting fails", async () => {
        const id = await draft(debit, 10, { notes: "before", items: twoItems });
        const before = await storedDraft(id);
        const countsBefore = await counts();
        const key = newKey("update-injected");
        const body = {
            ...expenseBody(debit, 4, { notes: "after", items: twoItems.slice(0, 1) }),
            id,
        };
        jest.spyOn(BalanceService.prototype, "updateAccountBalance").mockRejectedValueOnce(
            new Error("injected balance failure"),
        );

        const failed = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send(body);
        expect(failed.status).toBe(500);
        expect(await storedDraft(id)).toEqual(before);
        expect(await counts()).toEqual(countsBefore);

        const retried = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send(body);
        expect(retried.status).toBe(200);
        expect((await storedDraft(id)).items).toEqual([["first", "4.00"]]);
    });

    it("locks the stored account as well as the new one when the draft moves accounts", async () => {
        const id = await draft(debit, 6);
        const debitBefore = await latest(debit);
        const otherBefore = Number(await latest(otherDebit));
        const lock = await holdAccountLock(debit);
        let res;
        try {
            const updating = request(app)
                .put(`/api/transactions/${id}/process`)
                .set(HEADER, newKey("move"))
                .send({ ...expenseBody(otherDebit, 6), id })
                .then((r) => r);
            // The draft now names only otherDebit, yet the stored debit account must be locked.
            await waitForLockWait("Account");
            await lock.release();
            res = await updating;
        } finally {
            await lock.release().catch(() => undefined);
        }
        expect(res.status).toBe(200);
        expect(res.body.payAccountId).toBe(otherDebit);
        expect(await latest(debit)).toBe(debitBefore);
        expect(await latest(otherDebit)).toBe((otherBefore - 6).toFixed(2));
    });

    it("rejects a processed transaction with TRANSACTION_PROCESSED and writes nothing", async () => {
        const id = await draft(debit, 3);
        expect((await request(app).post(`/api/transactions/${id}/process`)).status).toBe(201);
        const stored = await storedDraft(id);
        const before = await counts();
        const key = newKey("processed");

        const res = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send({ ...expenseBody(debit, 30), id });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("TRANSACTION_PROCESSED");
        expect(await storedDraft(id)).toEqual(stored);
        expect(await counts()).toEqual(before);
        expect(await prisma.idempotencyRecord.findUnique({ where: { key } })).toBeNull();
    });

    it("requires a key", async () => {
        const id = await draft(debit, 3);
        const res = await request(app)
            .put(`/api/transactions/${id}/process`)
            .send({ ...expenseBody(debit, 3), id });
        expect(res.status).toBe(400);
        expect(res.body.field).toBe(HEADER);
        expect((await storedDraft(id)).processed).toBe(false);
    });
});

describe("POST /api/transactions/:id/process with an optional key", () => {
    it("replays a keyed retry, and rejects an unkeyed repeat or another draft with the key", async () => {
        const id = await draft(debit, 2);
        const other = await draft(debit, 2);
        const key = newKey("stored-process");

        const first = await request(app).post(`/api/transactions/${id}/process`).set(HEADER, key);
        expect(first.status).toBe(201);
        const before = await counts();

        const replay = await request(app).post(`/api/transactions/${id}/process`).set(HEADER, key);
        expect(replay.status).toBe(200);
        expect(replay.headers["idempotent-replayed"]).toBe("true");

        const unkeyed = await request(app).post(`/api/transactions/${id}/process`);
        expect(unkeyed.status).toBe(409);
        expect(unkeyed.body.code).toBe("TRANSACTION_PROCESSED");

        const wrongTarget = await request(app)
            .post(`/api/transactions/${other}/process`)
            .set(HEADER, key);
        expect(wrongTarget.status).toBe(409);
        expect(wrongTarget.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        expect(await counts()).toEqual(before);
        expect((await storedDraft(other)).processed).toBe(false);
    });
});

describe("refunds through Save & Process", () => {
    async function processedExpense(grandTotal: number): Promise<number> {
        const res = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, newKey("original"))
            .send(expenseBody(debit, grandTotal));
        expect(res.status).toBe(201);
        return res.body.id;
    }

    it("rejects a refund of a missing original with the same 400 as a draft create", async () => {
        const before = await counts();
        for (const path of ["/api/transactions", "/api/transactions/process"]) {
            const res = await request(app)
                .post(path)
                .set(HEADER, newKey("missing-original"))
                .send(refundBody(999999, debit, 5));
            expect(res.status).toBe(400);
            expect(res.body.code).toBe("VALIDATION_ERROR");
            expect(res.body.field).toBe("refundOfId");
        }
        expect(await counts()).toEqual(before);
    });

    it("rejects an over-limit update-and-process refund and keeps the draft", async () => {
        const original = await processedExpense(20);
        const created = await request(app)
            .post("/api/transactions")
            .send(refundBody(original, debit, 5));
        expect(created.status).toBe(201);
        const refundId = created.body.id;
        const stored = await storedDraft(refundId);
        const before = await counts();
        const key = newKey("refund-update");

        const res = await request(app)
            .put(`/api/transactions/${refundId}/process`)
            .set(HEADER, key)
            .send({ ...refundBody(original, debit, 20.01), id: refundId });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("REFUND_EXCEEDS_REMAINING");
        expect(await storedDraft(refundId)).toEqual(stored);
        expect(await counts()).toEqual(before);
        expect(await prisma.idempotencyRecord.findUnique({ where: { key } })).toBeNull();
    });

    it("processes only one of two parallel create-and-process refunds that exceed the original", async () => {
        const original = await processedExpense(50);
        const before = Number(await latest(debit));
        const countsBefore = await counts();
        const [winnerKey, loserKey] = [newKey("refund-a"), newKey("refund-b")];

        // Hold the first refund after it has locked the original, before its refund check.
        let releaseFirst!: () => void;
        let firstHoldsLocks!: () => void;
        const release = new Promise<void>((resolve) => (releaseFirst = resolve));
        const holding = new Promise<void>((resolve) => (firstHoldsLocks = resolve));
        const realCheck = refundRules.assertRefundAllowed;
        let calls = 0;
        jest.spyOn(refundRules, "assertRefundAllowed").mockImplementation(async (...args) => {
            if (++calls === 1) {
                firstHoldsLocks();
                await release;
            }
            return realCheck(...args);
        });
        const send = (key: string) =>
            request(app)
                .post("/api/transactions/process")
                .set(HEADER, key)
                .send(refundBody(original, debit, 30))
                .then((res) => res);

        const firstResult = send(winnerKey);
        await holding;
        // The second has no row of its own yet; it blocks on the original expense's lock.
        const secondResult = send(loserKey);
        try {
            await waitForLockWait("Transaction");
        } finally {
            releaseFirst();
        }

        const [winner, loser] = await Promise.all([firstResult, secondResult]);
        expect(winner.status).toBe(201);
        expect(loser.status).toBe(409);
        expect(loser.body.code).toBe("REFUND_EXCEEDS_REMAINING");
        const refunds = await prisma.transaction.findMany({ where: { refundOfId: original } });
        expect(refunds.map((refund) => refund.id)).toEqual([winner.body.id]);
        expect(await prisma.idempotencyRecord.findUnique({ where: { key: loserKey } })).toBeNull();
        expect(await latest(debit)).toBe((before + 30).toFixed(2));
        // Only the winner wrote: one transaction, one balance row, one record, and no items.
        expect(await prisma.balance.count({ where: { transactionId: winner.body.id } })).toBe(1);
        expect(await counts()).toEqual({
            transactions: countsBefore.transactions + 1,
            items: countsBefore.items,
            balances: countsBefore.balances + 1,
            records: countsBefore.records + 1,
        });
    });
});
