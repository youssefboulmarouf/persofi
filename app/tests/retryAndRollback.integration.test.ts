// R1-10: the rollback, repeated-request and double-processing cases not covered by the R1-05..R1-09-A
// suites: a draft create that fails after its insert, key reuse aimed at update-and-process,
// and double processing with a forced lock overlap (across endpoints too).

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { TransactionProcessorService } from "../src/transaction/TransactionProcessorService";
import * as idempotency from "../src/transaction/Idempotency";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
const HEADER = "Idempotency-Key";
let keySequence = 0;
let debit: number;

function newKey(label: string): string {
    return `${label}-${Date.now()}-${keySequence++}`;
}

function expenseBody(grandTotal: number, overrides: object = {}) {
    return {
        date: new Date().toISOString(),
        type: "Expense",
        notes: "retry and rollback",
        processed: false,
        payAccountId: debit,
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

const twoItems = [
    { description: "first", quantity: 1, unitPrice: 4, lineTotal: 4 },
    { description: "second", quantity: 2, unitPrice: 3, lineTotal: 6 },
];

async function counts() {
    const [transactions, items, balances, records] = await Promise.all([
        prisma.transaction.count(),
        prisma.transactionItem.count(),
        prisma.balance.count(),
        prisma.idempotencyRecord.count(),
    ]);
    return { transactions, items, balances, records };
}

async function latest(): Promise<string> {
    const row = await prisma.balance.findFirstOrThrow({
        where: { accountId: debit },
        orderBy: { id: "desc" },
    });
    return row.amount!.toFixed(2);
}

async function draft(grandTotal: number, overrides: object = {}): Promise<number> {
    const res = await request(app)
        .post("/api/transactions")
        .send(expenseBody(grandTotal, overrides));
    expect(res.status).toBe(201);
    return res.body.id;
}

async function stored(id: number) {
    const row = await prisma.transaction.findUniqueOrThrow({
        where: { id },
        include: { items: { orderBy: { id: "asc" } } },
    });
    return {
        processed: row.processed,
        notes: row.notes,
        grandTotal: row.grandTotal!.toFixed(2),
        items: row.items.map((item) => [item.id, item.description, item.lineTotal.toFixed(2)]),
    };
}

/** Pauses the next posting after its locks and claim are held, until `release` is called. */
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

beforeAll(async () => {
    const account = await prisma.account.create({
        data: { name: "Retry Rollback Debit", accountType: "Debit", currency: "CAD", active: true },
    });
    debit = account.id;
    const init = await prisma.transaction.create({
        data: {
            date: new Date(),
            type: "Init_Balance",
            processed: true,
            counterpartyAccountId: debit,
            amount: 1000,
        },
    });
    await prisma.balance.create({
        data: { accountId: debit, transactionId: init.id, amount: 1000, date: new Date() },
    });
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    // Disconnect even if cleanup fails, so Jest can exit and report the failure.
    try {
        await prisma.balance.deleteMany({ where: { accountId: debit } });
        const owned = { OR: [{ payAccountId: debit }, { counterpartyAccountId: debit }] };
        await prisma.transactionItem.deleteMany({ where: { transaction: owned } });
        await prisma.transaction.deleteMany({ where: owned });
        await prisma.account.delete({ where: { id: debit } });
    } finally {
        await disconnectLockObserver();
        await prisma.$disconnect();
    }
});

describe("rollback of a draft create", () => {
    it("removes the inserted transaction and items when a later step fails, and the key still works", async () => {
        const key = newKey("create-rollback");
        const before = await counts();
        jest.spyOn(idempotency, "recordIdempotency").mockRejectedValueOnce(
            new Error("injected failure after insert"),
        );

        const failed = await request(app)
            .post("/api/transactions")
            .set(HEADER, key)
            .send(expenseBody(10, { items: twoItems }));
        expect(failed.status).toBe(500);
        expect(failed.body.code).toBe("INTERNAL_ERROR");
        expect(await counts()).toEqual(before);

        const retried = await request(app)
            .post("/api/transactions")
            .set(HEADER, key)
            .send(expenseBody(10, { items: twoItems }));
        expect(retried.status).toBe(201);
        expect((await stored(retried.body.id)).items).toHaveLength(2);
    });
});

describe("key reuse aimed at update-and-process", () => {
    it("rejects the same key with a changed payload or another operation and writes nothing", async () => {
        const id = await draft(5);
        const other = await draft(5);
        const key = newKey("update-reuse");
        const body = { ...expenseBody(6, { notes: "posted" }), id };
        const first = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send(body);
        expect(first.status).toBe(200);

        const before = await counts();
        const balance = await latest();
        const record = await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } });
        const posted = await stored(id);
        const untouched = await stored(other);

        const attempts = [
            // Same operation and target, changed payload.
            request(app)
                .put(`/api/transactions/${id}/process`)
                .set(HEADER, key)
                .send({ ...body, grandTotal: 7, subtotal: 7 }),
            // Same operation, another draft.
            request(app)
                .put(`/api/transactions/${other}/process`)
                .set(HEADER, key)
                .send({ ...body, id: other }),
            // Other operations with the same key.
            request(app)
                .post("/api/transactions/process")
                .set(HEADER, key)
                .send(expenseBody(6, { notes: "posted" })),
            request(app)
                .put(`/api/transactions/${other}`)
                .set(HEADER, key)
                .send({ ...body, id: other }),
            request(app).post(`/api/transactions/${other}/process`).set(HEADER, key),
        ];
        for (const attempt of attempts) {
            const res = await attempt;
            expect(res.status).toBe(409);
            expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        }

        expect(await counts()).toEqual(before);
        expect(await latest()).toBe(balance);
        expect(await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } })).toEqual(
            record,
        );
        expect(await stored(id)).toEqual(posted);
        expect(await stored(other)).toEqual(untouched);
    });

    it("does not process a draft with a key that a create-and-process already used", async () => {
        const key = newKey("create-then-update");
        const created = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(expenseBody(4));
        expect(created.status).toBe(201);

        const id = await draft(4, { items: twoItems.slice(0, 1) });
        const before = await counts();
        const balance = await latest();
        const original = await stored(id);

        const res = await request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send({ ...expenseBody(4), id });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        expect(await stored(id)).toEqual(original);
        expect(await counts()).toEqual(before);
        expect(await latest()).toBe(balance);
    });
});

describe("double processing with a forced overlap", () => {
    it("posts once when a second process arrives while the first holds the draft", async () => {
        const id = await draft(11);
        const before = Number(await latest());
        const hold = holdFirstPosting();

        const first = request(app)
            .post(`/api/transactions/${id}/process`)
            .then((r) => r);
        await hold.holding;
        const second = request(app)
            .post(`/api/transactions/${id}/process`)
            .then((r) => r);
        await waitForLockWait("Transaction");
        hold.release();

        const [a, b] = await Promise.all([first, second]);
        expect(a.status).toBe(201);
        expect(b.status).toBe(409);
        expect(b.body.code).toBe("TRANSACTION_PROCESSED");
        expect(await prisma.balance.count({ where: { transactionId: id } })).toBe(1);
        expect(await latest()).toBe((before - 11).toFixed(2));
    });

    it("rejects an update-and-process that waited for a process of the same draft, unchanged", async () => {
        const id = await draft(9, { notes: "first wins", items: twoItems });
        const before = Number(await latest());
        const hold = holdFirstPosting();

        const first = request(app)
            .post(`/api/transactions/${id}/process`)
            .then((r) => r);
        await hold.holding;
        const key = newKey("late-update");
        const second = request(app)
            .put(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send({ ...expenseBody(90, { notes: "second loses" }), id })
            .then((r) => r);
        await waitForLockWait("Transaction");
        hold.release();

        const [a, b] = await Promise.all([first, second]);
        expect(a.status).toBe(201);
        expect(b.status).toBe(409);
        expect(b.body.code).toBe("TRANSACTION_PROCESSED");
        const after = await stored(id);
        expect(after.notes).toBe("first wins");
        expect(after.grandTotal).toBe("9.00");
        expect(after.items).toHaveLength(2);
        expect(await prisma.balance.count({ where: { transactionId: id } })).toBe(1);
        expect(await latest()).toBe((before - 9).toFixed(2));
        expect(await prisma.idempotencyRecord.findUnique({ where: { key } })).toBeNull();
    });
});

describe("processing the draft the user confirmed (R1-22)", () => {
    const processAs = (id: number, expected: object, key: string) =>
        request(app)
            .post(`/api/transactions/${id}/process`)
            .set(HEADER, key)
            .send({ expected })
            .then((r) => r);
    const shown = async (id: number) => (await request(app).get(`/api/transactions/${id}`)).body;

    it("posts an unchanged draft with items, and replays the same key", async () => {
        const id = await draft(10, { items: twoItems });
        const expected = await shown(id);
        const key = newKey("confirmed");
        expect((await processAs(id, expected, key)).status).toBe(201);
        const before = await counts();
        expect((await processAs(id, expected, key)).status).toBe(200);
        expect(await counts()).toEqual(before);
    });

    it.each([
        ["amount", { subtotal: 12, grandTotal: 12 }],
        ["date", { date: "2031-01-01T00:00:00.000Z" }],
        ["items", { items: [twoItems[0], { ...twoItems[1], description: "swapped" }] }],
    ])("rejects a draft whose %s changed, and doesn't consume the key", async (_field, edit) => {
        const id = await draft(10, { items: twoItems });
        const expected = await shown(id);
        const edited = await request(app)
            .put(`/api/transactions/${id}`)
            .send({ ...expenseBody(10, { items: twoItems, ...edit }), id });
        expect(edited.status).toBe(200);
        const before = await counts();
        const balance = await latest();
        const key = newKey("changed");

        const res = await processAs(id, expected, key);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("TRANSACTION_CHANGED");
        expect((await stored(id)).processed).toBe(false);
        expect(await counts()).toEqual(before);
        expect(await latest()).toBe(balance);
        expect(await prisma.idempotencyRecord.findUnique({ where: { key } })).toBeNull();
    });

    it("rejects a draft whose edit commits while the process request waits for it", async () => {
        const id = await draft(10);
        const expected = await shown(id);
        const balance = await latest();
        const key = newKey("overlap");
        let waiting!: Promise<request.Response>;
        await prisma.$transaction(
            async (tx) => {
                await tx.transaction.update({
                    where: { id },
                    data: { subtotal: 99, grandTotal: 99 },
                });
                waiting = processAs(id, expected, key);
                await waitForLockWait("Transaction");
            },
            { timeout: 10000 },
        );

        const res = await waiting;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("TRANSACTION_CHANGED");
        expect((await stored(id)).processed).toBe(false);
        expect(await prisma.balance.count({ where: { transactionId: id } })).toBe(0);
        expect(await latest()).toBe(balance);
    });

    it("rejects an expected draft with another id", async () => {
        const id = await draft(10);
        const res = await processAs(id, { ...(await shown(id)), id: id + 1 }, newKey("other-id"));
        expect(res.status).toBe(400);
        expect(res.body.field).toBe("expected.id");
        expect((await stored(id)).processed).toBe(false);
    });
});
