// R1-23 over HTTP: due months, adding them as drafts, skipping, pausing. Dates are pinned in 2031
// so the back-dating rule and the real calendar never interfere.

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { TransactionService } from "../src/transaction/TransactionService";
import { deleteAccounts } from "./support/balances";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
const URL = "/api/recurring-payments";
const TODAY = "2031-03-10";
let debit: number;
let otherDebit: number;
let inactive: number;
let category: number;
let store: number;
let person: number;

const body = (overrides: object = {}) => ({
    name: "Gym",
    amount: 30.5,
    dayOfMonth: 5,
    startMonth: "2031-01",
    payAccountId: debit,
    storeId: null,
    personId: null,
    categoryId: null,
    notes: null,
    ...overrides,
});

async function create(overrides: object = {}): Promise<number> {
    const res = await request(app).post(URL).send(body(overrides));
    expect(res.status).toBe(201);
    return res.body.id;
}

/** Due months of one payment. */
async function due(id: number, today = TODAY): Promise<string[]> {
    const res = await request(app).get(`${URL}/due`).query({ today });
    expect(res.status).toBe(200);
    return res.body
        .filter((d: { recurringPaymentId: number }) => d.recurringPaymentId === id)
        .map((d: { month: string }) => d.month);
}

let keys = 0;
const newKey = () => `recurring-${Date.now()}-${keys++}`;

/** Sends the selections as they are, as a new request unless a key is given. */
const send = (payments: object[], today = TODAY, key = newKey()) =>
    request(app)
        .post(`${URL}/due/drafts`)
        .set("Idempotency-Key", key)
        .send({ today, payments })
        .then((r) => r);

/** A payment's current revision, from the due list; a far day lists every active payment. */
async function revision(id: number): Promise<string> {
    const res = await request(app).get(`${URL}/due`).query({ today: "2032-12-31" });
    const listed = res.body.find(
        (d: { recurringPaymentId: number }) => d.recurringPaymentId === id,
    );
    return listed?.revision ?? "not listed";
}

/** Adds selections as a client that has just listed them. */
const add = async (payments: { recurringPaymentId: number }[], today = TODAY) =>
    send(
        await Promise.all(
            payments.map(async (p) => ({ ...p, revision: await revision(p.recurringPaymentId) })),
        ),
        today,
    );
const pick = (recurringPaymentId: number, month: string, amount = 30.5) => ({
    recurringPaymentId,
    month,
    amount,
});

async function counts() {
    const [transactions, items, balances, occurrences] = await Promise.all([
        prisma.transaction.count(),
        prisma.transactionItem.count(),
        prisma.balance.count(),
        prisma.recurringPaymentOccurrence.count(),
    ]);
    return { transactions, items, balances, occurrences };
}

beforeAll(async () => {
    const account = (name: string, active: boolean) =>
        prisma.account.create({
            data: { name, accountType: "Debit", currency: "CAD", active },
        });
    debit = (await account("Recurring Debit", true)).id;
    otherDebit = (await account("Recurring Other", true)).id;
    inactive = (await account("Recurring Closed", false)).id;
    category = (await prisma.category.create({ data: { name: "Memberships", active: true } })).id;
    store = (await prisma.store.create({ data: { name: "Recurring Gym", active: true } })).id;
    person = (await prisma.person.create({ data: { name: "Recurring Person", active: true } })).id;
    const init = await prisma.transaction.create({
        data: {
            date: new Date("2031-01-01T00:00:00.000Z"),
            type: "Init_Balance",
            processed: true,
            counterpartyAccountId: debit,
            amount: 1000,
        },
    });
    await prisma.balance.create({
        data: { accountId: debit, transactionId: init.id, amount: 1000, date: init.date },
    });
});

afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.recurringPayment.deleteMany();
});

afterAll(async () => {
    try {
        await deleteAccounts(prisma, debit, otherDebit, inactive);
        await prisma.category.delete({ where: { id: category } });
        await prisma.store.delete({ where: { id: store } });
        await prisma.person.delete({ where: { id: person } });
    } finally {
        await disconnectLockObserver();
        await prisma.$disconnect();
    }
});

describe("managing recurring payments", () => {
    it("creates, lists, updates and deletes one", async () => {
        const id = await create({ storeId: store, personId: person, notes: "family plan" });
        const listed = (await request(app).get(URL)).body.find((p: { id: number }) => p.id === id);
        expect(listed).toEqual({
            ...body({ storeId: store, personId: person, notes: "family plan" }),
            id,
            active: true,
            skippedMonths: [],
        });

        const updated = await request(app)
            .put(`${URL}/${id}`)
            .send(body({ amount: 35, active: false }));
        expect(updated.status).toBe(200);
        // `active` changes only through pause and resume.
        expect(updated.body).toMatchObject({ amount: 35, storeId: null, active: true });

        expect((await request(app).delete(`${URL}/${id}`)).status).toBe(204);
        const gone = await request(app).put(`${URL}/${id}`).send(body());
        expect(gone.status).toBe(404);
        expect(gone.body.code).toBe("NOT_FOUND");
    });

    it.each([
        ["name", { name: "  " }],
        ["name", { name: "x".repeat(81) }],
        ["amount", { amount: 0 }],
        ["amount", { amount: 1.234 }],
        ["amount", { amount: null }],
        ["dayOfMonth", { dayOfMonth: 32 }],
        ["dayOfMonth", { dayOfMonth: 0 }],
        ["startMonth", { startMonth: "2031-13" }],
        ["payAccountId", { payAccountId: 99999999 }],
        ["storeId", { storeId: 99999999 }],
        ["personId", { personId: 99999999 }],
        ["categoryId", { categoryId: 99999999 }],
        ["notes", { notes: "x".repeat(101) }],
    ])("rejects a bad %s and writes nothing", async (field, overrides) => {
        const before = await prisma.recurringPayment.count();
        const res = await request(app).post(URL).send(body(overrides));
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field });
        expect(await prisma.recurringPayment.count()).toBe(before);
    });
});

describe("adding due months as drafts", () => {
    it("creates one draft a month with the right date and amount, and no balance change", async () => {
        const id = await create({ storeId: store, personId: person, notes: "family plan" });
        expect(await due(id)).toEqual(["2031-01", "2031-02", "2031-03"]);
        const before = await counts();

        const res = await add([pick(id, "2031-01"), pick(id, "2031-02", 32), pick(id, "2031-03")]);
        expect(res.status).toBe(201);
        expect(
            res.body.map((t: any) => [
                t.date.slice(0, 10),
                t.grandTotal,
                t.subtotal,
                t.taxTotal,
                t.amount,
                t.processed,
                t.items.length,
            ]),
        ).toEqual([
            ["2031-01-05", 30.5, 30.5, 0, 0, false, 0],
            ["2031-02-05", 32, 32, 0, 0, false, 0],
            ["2031-03-05", 30.5, 30.5, 0, 0, false, 0],
        ]);
        expect(res.body[0]).toMatchObject({
            type: "Expense",
            notes: "Gym — family plan",
            payAccountId: debit,
            storeId: store,
            personId: person,
        });
        expect(await counts()).toEqual({
            ...before,
            transactions: before.transactions + 3,
            occurrences: before.occurrences + 3,
        });
        expect(await due(id)).toEqual([]);
    });

    it("gives a payment with a category one item for the full amount", async () => {
        const id = await create({ categoryId: category });
        const res = await add([pick(id, "2031-01", 31)]);
        expect(res.status).toBe(201);
        expect(res.body[0].items).toHaveLength(1);
        expect(res.body[0].items[0]).toMatchObject({
            description: "Gym",
            quantity: 1,
            unitPrice: 31,
            lineTotal: 31,
            categoryId: category,
        });
    });

    it("writes nothing when one of the rows can't be added", async () => {
        const ok = await create();
        const closed = await create({ name: "Closed", payAccountId: inactive });
        await request(app).put(`${URL}/${ok}/skips/2031-02`).send({ today: TODAY });
        const before = await counts();
        const good = pick(ok, "2031-01");

        const cases: [ReturnType<typeof pick>, number, string][] = [
            [pick(closed, "2031-01"), 409, "RECURRING_ACCOUNT_INACTIVE"],
            [pick(ok, "2031-02"), 409, "RECURRING_MONTH_RECORDED"],
            [pick(ok, "2031-04"), 409, "RECURRING_NOT_DUE"],
            [pick(ok, "2030-12"), 409, "RECURRING_NOT_DUE"],
            [pick(99999999, "2031-01"), 404, "NOT_FOUND"],
            [pick(ok, "2031-03", 0), 400, "VALIDATION_ERROR"],
            [good, 400, "VALIDATION_ERROR"], // Listed twice.
        ];
        for (const [bad, status, code] of cases) {
            const res = await add([good, bad]);
            expect([res.status, res.body.code]).toEqual([status, code]);
            expect(await counts()).toEqual(before);
        }
        expect((await add([])).body).toMatchObject({ code: "VALIDATION_ERROR", field: "payments" });
    });

    it("creates one draft when a second request for the month arrives during the first", async () => {
        const id = await create();
        const before = await counts();
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const real = TransactionService.prototype.createDraftIn;
        const createDraft = jest
            .spyOn(TransactionService.prototype, "createDraftIn")
            .mockImplementationOnce(async function (this: TransactionService, ...args) {
                held();
                await released;
                return real.apply(this, args);
            });

        const first = add([pick(id, "2031-01")]);
        await holding;
        const second = add([pick(id, "2031-01")]);
        try {
            await waitForLockWait("RecurringPayment");
        } finally {
            release(); // Also when no wait is seen, or the first request would hang Jest.
        }

        const [a, b] = await Promise.all([first, second]);
        expect(a.status).toBe(201);
        expect(b.status).toBe(409);
        expect(b.body.code).toBe("RECURRING_MONTH_RECORDED");
        // The second was turned away before it inserted anything.
        expect(createDraft).toHaveBeenCalledTimes(1);
        expect(await counts()).toEqual({
            ...before,
            transactions: before.transactions + 1,
            occurrences: before.occurrences + 1,
        });
    });

    it("makes the month due again when its draft is deleted", async () => {
        const id = await create();
        const [draft] = (await add([pick(id, "2031-02")])).body;
        expect(await due(id)).toEqual(["2031-01", "2031-03"]);
        expect((await request(app).delete(`/api/transactions/${draft.id}`)).status).toBe(204);
        expect(await due(id)).toEqual(["2031-01", "2031-02", "2031-03"]);
    });

    it("leaves created transactions alone when the payment is edited or deleted", async () => {
        const id = await create();
        const [draft] = (await add([pick(id, "2031-01")])).body;
        await request(app)
            .put(`${URL}/${id}`)
            .send(body({ name: "Pool", amount: 99, dayOfMonth: 20 }));
        expect((await request(app).get(`/api/transactions/${draft.id}`)).body).toEqual(draft);
        // Still recorded under the new schedule.
        expect(await due(id)).toEqual(["2031-02"]);

        await request(app).delete(`${URL}/${id}`);
        expect((await request(app).get(`/api/transactions/${draft.id}`)).body).toEqual(draft);
        expect(await prisma.recurringPaymentOccurrence.count()).toBe(0);
    });

    it("posts a due membership before a later purchase already saved as a draft", async () => {
        const id = await create({ amount: 30 });
        const groceries = await request(app).post("/api/transactions").send({
            date: "2031-01-12T00:00:00.000Z",
            type: "Expense",
            notes: "groceries",
            processed: false,
            payAccountId: debit,
            subtotal: 100,
            taxTotal: 0,
            grandTotal: 100,
            amount: 0,
            items: [],
        });
        const [gym] = (await add([pick(id, "2031-01", 30)])).body;
        // What "Process all drafts" sends: oldest first, each with the draft it showed.
        for (const draft of [gym, groceries.body]) {
            const res = await request(app)
                .post(`/api/transactions/${draft.id}/process`)
                .set("Idempotency-Key", `r1-23-${draft.id}`)
                .send({ expected: draft });
            expect(res.status).toBe(201);
        }
        const rows = await prisma.balance.findMany({
            where: { accountId: debit },
            orderBy: { id: "asc" },
        });
        expect(rows.map((b) => [b.date.toISOString().slice(0, 10), Number(b.amount)])).toEqual([
            ["2031-01-01", 1000],
            ["2031-01-05", 970],
            ["2031-01-12", 870],
        ]);
    });
});

describe("adding what the user reviewed (R1-23-F2)", () => {
    /** Transactions, items, balances and processed flags, to show a refusal wrote nothing. */
    async function snapshot() {
        const [transactions, items, balances, occurrences] = await Promise.all([
            prisma.transaction.findMany({ orderBy: { id: "asc" } }),
            prisma.transactionItem.findMany({ orderBy: { id: "asc" } }),
            prisma.balance.findMany({ orderBy: { id: "asc" } }),
            prisma.recurringPaymentOccurrence.findMany({ orderBy: { id: "asc" } }),
        ]);
        return { transactions, items, balances, occurrences };
    }

    it.each([
        ["pay account", () => ({ payAccountId: otherDebit })],
        ["charge day", () => ({ dayOfMonth: 6 })],
        ["name", () => ({ name: "Pool" })],
        ["usual amount", () => ({ amount: 31 })],
        ["store", () => ({ storeId: store })],
        ["person", () => ({ personId: person })],
        ["category", () => ({ categoryId: category })],
        ["notes", () => ({ notes: "changed" })],
    ])("refuses the whole request when the %s changed after listing", async (_name, change) => {
        const id = await create();
        const unchanged = await create({ name: "Unchanged" });
        const reviewed = { ...pick(id, "2031-01"), revision: await revision(id) };
        const good = { ...pick(unchanged, "2031-01"), revision: await revision(unchanged) };
        expect((await request(app).put(`${URL}/${id}`).send(body(change()))).status).toBe(200);
        expect(await due(id)).toContain("2031-01"); // Still due, so only the comparison stops it.
        const before = await snapshot();

        const res = await send([good, reviewed]);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("RECURRING_PAYMENT_CHANGED");
        expect(await snapshot()).toEqual(before);
    });

    it("accepts an unchanged payment with another amount, even after it was saved unchanged", async () => {
        const id = await create();
        const reviewed = { ...pick(id, "2031-01", 45.25), revision: await revision(id) };
        expect((await request(app).put(`${URL}/${id}`).send(body())).status).toBe(200);
        const res = await send([reviewed]);
        expect(res.status).toBe(201);
        expect(res.body[0].grandTotal).toBe(45.25);
    });

    it("refuses a change that commits while the request waits for the payment's row", async () => {
        const id = await create();
        const reviewed = { ...pick(id, "2031-01"), revision: await revision(id) };
        const before = await snapshot();
        let waiting!: ReturnType<typeof send>;
        await prisma.$transaction(
            async (tx) => {
                await tx.recurringPayment.update({
                    where: { id },
                    data: { payAccountId: otherDebit },
                });
                waiting = send([reviewed]);
                await waitForLockWait("RecurringPayment");
            },
            { timeout: 10000 },
        );
        const res = await waiting;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("RECURRING_PAYMENT_CHANGED");
        expect(await snapshot()).toEqual(before);
    });

    it("needs the revision", async () => {
        const id = await create();
        const before = await snapshot();
        const res = await send([pick(id, "2031-01")]);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
            code: "VALIDATION_ERROR",
            field: "payments[0].revision",
        });
        expect(await snapshot()).toEqual(before);
    });

    it("keeps the earlier answers: recorded, not due, inactive account", async () => {
        const id = await create();
        const stale = { ...pick(id, "2031-01"), revision: "older" };
        await request(app).put(`${URL}/${id}/skips/2031-01`).send({ today: TODAY });
        expect((await send([stale])).body.code).toBe("RECURRING_MONTH_RECORDED");
        expect((await send([{ ...stale, month: "2031-04" }])).body.code).toBe("RECURRING_NOT_DUE");
        const closed = await create({ payAccountId: inactive });
        expect((await add([pick(closed, "2031-01")])).body.code).toBe("RECURRING_ACCOUNT_INACTIVE");
    });
});

describe("repeating an add whose answer was lost (R1-23-F7)", () => {
    const reviewed = async (id: number, month = "2031-01") => ({
        ...pick(id, month),
        revision: await revision(id),
    });

    it("answers a repeat with the same drafts and writes nothing", async () => {
        const id = await create({ categoryId: category });
        const other = await create({ name: "Pool" });
        const payments = [await reviewed(id), await reviewed(other), await reviewed(id, "2031-02")];
        const key = newKey();
        const first = await send(payments, TODAY, key);
        expect(first.status).toBe(201);
        const before = await counts();

        const again = await send(payments, TODAY, key);
        expect(again.status).toBe(200);
        expect(again.headers["idempotent-replayed"]).toBe("true");
        expect(again.body).toHaveLength(3);
        expect(again.body).toEqual(first.body);
        expect(await counts()).toEqual(before);

        // Also after the payment changed: the repeat is about what was added, not what is there.
        await request(app)
            .put(`${URL}/${id}`)
            .send(body({ amount: 99 }));
        expect((await send(payments, TODAY, key)).body).toEqual(first.body);
        expect(await counts()).toEqual(before);
    });

    it("waits for a first attempt still running, and creates its drafts once", async () => {
        const payments = [await reviewed(await create())];
        const key = newKey();
        const before = await counts();
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const real = TransactionService.prototype.createDraftIn;
        const createDraft = jest
            .spyOn(TransactionService.prototype, "createDraftIn")
            .mockImplementationOnce(async function (this: TransactionService, ...args) {
                held();
                await released;
                return real.apply(this, args);
            });

        const first = send(payments, TODAY, key);
        await holding;
        let answered = false;
        const again = send(payments, TODAY, key).finally(() => (answered = true));
        try {
            await waitForLockWait("RecurringPayment");
            // The list doesn't have the draft yet, and the repeat doesn't answer before it does.
            expect(await counts()).toEqual(before);
            expect(answered).toBe(false);
        } finally {
            release();
        }

        const [a, b] = await Promise.all([first, again]);
        expect([a.status, b.status]).toEqual([201, 200]);
        expect(b.body).toEqual(a.body);
        expect(createDraft).toHaveBeenCalledTimes(1);
        expect(await counts()).toEqual({
            ...before,
            transactions: before.transactions + 1,
            occurrences: before.occurrences + 1,
        });
    });

    it("lets a repeat succeed after a refusal, which doesn't use up the key", async () => {
        const id = await create();
        const payments = [await reviewed(id)];
        const key = newKey();
        await request(app).put(`${URL}/${id}/skips/2031-01`).send({ today: TODAY });
        const refused = await send(payments, TODAY, key);
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe("RECURRING_MONTH_RECORDED");
        await request(app).delete(`${URL}/${id}/skips/2031-01`);
        expect((await send(payments, TODAY, key)).status).toBe(201);
    });

    it("refuses the key for another request, with or without shared payments", async () => {
        const id = await create();
        const other = await create({ name: "Pool" });
        const payments = [await reviewed(id)];
        const key = newKey();
        expect((await send(payments, TODAY, key)).status).toBe(201);
        const before = await counts();
        for (const [changed, today] of [
            [[{ ...payments[0], amount: 31 }], TODAY],
            [[await reviewed(other)], TODAY],
            [payments, "2031-03-11"],
        ] as const) {
            const res = await send([...changed], today, key);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        }
        expect(await counts()).toEqual(before);
    });

    it("writes nothing when another request takes the key meanwhile", async () => {
        const mine = [await reviewed(await create())];
        const theirs = [await reviewed(await create({ name: "Pool" }))];
        const key = newKey();
        const before = await counts();
        // Different payments, so no lock is shared: theirs commits while mine is halfway.
        const real = TransactionService.prototype.createDraftIn;
        let other!: Awaited<ReturnType<typeof send>>;
        jest.spyOn(TransactionService.prototype, "createDraftIn").mockImplementationOnce(
            async function (this: TransactionService, ...args) {
                other = await send(theirs, TODAY, key);
                return real.apply(this, args);
            },
        );
        const res = await send(mine, TODAY, key);
        expect(other.status).toBe(201);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
        expect(await counts()).toEqual({
            ...before,
            transactions: before.transactions + 1,
            occurrences: before.occurrences + 1,
        });
    });

    describe("after a draft of the add was deleted (R1-23-F8)", () => {
        const remove = async (id: number) =>
            expect((await request(app).delete(`/api/transactions/${id}`)).status).toBe(204);

        async function expectRefused(payments: object[], key: string) {
            const before = await counts();
            const again = await send(payments, TODAY, key);
            expect(again.status).toBe(409);
            expect(again.body.code).toBe("RECURRING_DRAFTS_DELETED");
            expect(await counts()).toEqual(before);
        }

        it("doesn't create the only draft again; a new key does", async () => {
            const id = await create();
            const payments = [await reviewed(id)];
            const key = newKey();
            const first = await send(payments, TODAY, key);
            await remove(first.body[0].id);
            await expectRefused(payments, key);
            await expectRefused(payments, key);
            expect(await due(id)).toContain("2031-01");

            const wanted = await send(payments);
            expect(wanted.status).toBe(201);
            expect(wanted.body[0].id).not.toBe(first.body[0].id);
            // Both adds keep their own answer.
            await expectRefused(payments, key);
        });

        it.each([0, 1])("never answers with a replacement of draft %i", async (deleted) => {
            const id = await create();
            const payments = [await reviewed(id), await reviewed(id, "2031-02")];
            const key = newKey();
            const first = await send(payments, TODAY, key);
            expect(first.status).toBe(201);
            await remove(first.body[deleted].id);
            await expectRefused(payments, key);

            const newer = [{ ...payments[deleted], amount: 44 }];
            const newerKey = newKey();
            const replacement = await send(newer, TODAY, newerKey);
            expect(replacement.status).toBe(201);
            await expectRefused(payments, key);
            // The later add replays as itself.
            const again = await send(newer, TODAY, newerKey);
            expect(again.status).toBe(200);
            expect(again.body).toEqual(replacement.body);
        });

        it("still answers with the drafts when only the payment was deleted", async () => {
            const id = await create();
            const payments = [await reviewed(id)];
            const key = newKey();
            const first = await send(payments, TODAY, key);
            expect((await request(app).delete(`${URL}/${id}`)).status).toBe(204);
            const before = await counts();
            const again = await send(payments, TODAY, key);
            expect(again.status).toBe(200);
            expect(again.body).toEqual(first.body);
            expect(await counts()).toEqual(before);

            const fresh = await send(payments);
            expect(fresh.status).toBe(404);
            expect(fresh.body.code).toBe("NOT_FOUND");
            expect(await counts()).toEqual(before);
        });
    });

    it("needs a key", async () => {
        const payments = [await reviewed(await create())];
        const before = await counts();
        const res = await request(app).post(`${URL}/due/drafts`).send({ today: TODAY, payments });
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: "Idempotency-Key" });
        expect(await counts()).toEqual(before);
    });
});

describe("skipping, pausing and resuming", () => {
    it("hides a skipped month until the skip is undone", async () => {
        const id = await create();
        const skip = `${URL}/${id}/skips/2031-02`;
        expect((await request(app).put(skip).send({ today: TODAY })).status).toBe(204);
        expect(await due(id)).toEqual(["2031-01", "2031-03"]);
        const listed = (await request(app).get(URL)).body.find((p: { id: number }) => p.id === id);
        expect(listed.skippedMonths).toEqual(["2031-02"]);

        const again = await request(app).put(skip).send({ today: TODAY });
        expect(again.status).toBe(409);
        expect(again.body.code).toBe("RECURRING_MONTH_RECORDED");

        expect((await request(app).delete(skip)).status).toBe(204);
        expect(await due(id)).toEqual(["2031-01", "2031-02", "2031-03"]);
    });

    it("doesn't undo an added month as if it were skipped", async () => {
        const id = await create();
        await add([pick(id, "2031-01")]);
        const before = await counts();
        const res = await request(app).delete(`${URL}/${id}/skips/2031-01`);
        expect(res.status).toBe(404);
        expect(res.body.code).toBe("NOT_FOUND");
        expect(await counts()).toEqual(before);
    });

    it("drops the months missed while paused, and refuses to add them meanwhile", async () => {
        const id = await create();
        const act = (action: string) =>
            request(app).post(`${URL}/${id}/${action}`).send({ today: TODAY });
        // Resuming one that isn't paused changes nothing.
        expect((await act("resume")).body.startMonth).toBe("2031-01");

        expect((await act("pause")).body.active).toBe(false);
        expect(await due(id)).toEqual([]);
        const before = await counts();
        const refused = await add([pick(id, "2031-01")]);
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe("RECURRING_NOT_DUE");
        expect(await counts()).toEqual(before);

        expect((await act("resume")).body).toMatchObject({ active: true, startMonth: "2031-03" });
        expect(await due(id)).toEqual(["2031-03"]);
    });

    it("needs the user's day", async () => {
        const res = await request(app).get(`${URL}/due`);
        expect(res.status).toBe(400);
        expect(res.body.field).toBe("today");
    });
});
