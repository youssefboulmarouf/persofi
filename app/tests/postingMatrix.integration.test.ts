// R1-10: every cell of docs/POSTING_MATRIX.md over HTTP, through all three posting endpoints.
// BalanceEffects.test.ts covers the same matrix as pure unit tests; this file proves the
// endpoints load the right accounts and write exactly the computed rows, and that each
// rejection returns its code and writes nothing.

import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";

type AccountType = "Debit" | "Credit" | "Cash" | "Saving";
type Mode = "process" | "create-and-process" | "update-and-process";

const prisma = new PrismaClient();
const HEADER = "Idempotency-Key";
const ALL: AccountType[] = ["Debit", "Credit", "Cash", "Saving"];
const NON_CREDIT: AccountType[] = ["Debit", "Cash", "Saving"];
const MODES: Mode[] = ["process", "create-and-process", "update-and-process"];

// Fixed dates keep the back-dating rule out of the way: every posting is after every
// initial balance, and the result doesn't depend on when the suite runs.
const INIT_DATE = new Date("2030-01-01T00:00:00.000Z");
const POST_DATE = "2030-01-15T00:00:00.000Z";
const START = "1000.00";

const accountIds: number[] = [];
/** Two accounts per type ("A" and "B") so that same-type transfers use distinct accounts. */
const fixture: Record<string, number> = {};
let scratch: number;
let keySequence = 0;

async function makeAccount(name: string, accountType: AccountType, start: string | null) {
    const account = await prisma.account.create({
        data: { name, accountType, currency: "CAD", active: true },
    });
    accountIds.push(account.id);
    if (start !== null) {
        const init = await prisma.transaction.create({
            data: {
                date: INIT_DATE,
                type: "Init_Balance",
                processed: true,
                counterpartyAccountId: account.id,
                amount: start,
            },
        });
        await prisma.balance.create({
            data: {
                accountId: account.id,
                transactionId: init.id,
                amount: start,
                date: INIT_DATE,
            },
        });
    }
    return account.id;
}

function base(overrides: object) {
    return {
        date: POST_DATE,
        notes: "posting matrix",
        processed: false,
        payAccountId: null,
        counterpartyAccountId: null,
        storeId: null,
        personId: null,
        refundOfId: null,
        subtotal: 0,
        taxTotal: 0,
        grandTotal: 0,
        amount: 0,
        items: [],
        ...overrides,
    };
}

const expense = (payAccountId: number, subtotal = 10, taxTotal = 2.34) =>
    base({
        type: "Expense",
        payAccountId,
        subtotal,
        taxTotal,
        grandTotal: Number((subtotal + taxTotal).toFixed(2)),
    });
const income = (counterpartyAccountId: number) =>
    base({ type: "Income", counterpartyAccountId, amount: 25.5 });
const transfer = (payAccountId: number, counterpartyAccountId: number) =>
    base({ type: "Transfer", payAccountId, counterpartyAccountId, amount: 25.5 });
const creditPayment = (payAccountId: number, counterpartyAccountId: number) =>
    base({ type: "Credit_Payment", payAccountId, counterpartyAccountId, amount: 25.5 });
const refund = (counterpartyAccountId: number, refundOfId: number) =>
    base({
        type: "Refund",
        counterpartyAccountId,
        refundOfId,
        subtotal: 10,
        taxTotal: 2.34,
        grandTotal: 12.34,
    });
const initBalance = (counterpartyAccountId: number, amount: number) =>
    base({ type: "Init_Balance", counterpartyAccountId, amount });

/** Latest balance of each account, as a 2-dp string, or null when it has none. */
async function latestBalances(ids: number[]): Promise<Map<number, string | null>> {
    const result = new Map<number, string | null>();
    for (const accountId of ids) {
        const row = await prisma.balance.findFirst({
            where: { accountId },
            orderBy: { id: "desc" },
        });
        result.set(accountId, row ? row.amount!.toFixed(2) : null);
    }
    return result;
}

async function counts() {
    const [transactions, processed, items, balances, records] = await Promise.all([
        prisma.transaction.count(),
        prisma.transaction.count({ where: { processed: true } }),
        prisma.transactionItem.count(),
        prisma.balance.count(),
        prisma.idempotencyRecord.count(),
    ]);
    return { transactions, processed, items, balances, records };
}

async function snapshot(id: number) {
    const row = await prisma.transaction.findUniqueOrThrow({
        where: { id },
        include: { items: { orderBy: { id: "asc" } } },
    });
    const { updatedAt: _updatedAt, ...fields } = row as typeof row & { updatedAt?: Date };
    return fields;
}

/** A processed expense to refund; its own balance effect happens before the case's snapshot. */
async function processedExpense(payAccountId: number): Promise<number> {
    const res = await request(app)
        .post("/api/transactions/process")
        .set(HEADER, `matrix-original-${Date.now()}-${keySequence++}`)
        .send(expense(payAccountId, 20, 0));
    expect(res.status).toBe(201);
    return res.body.id;
}

interface Attempt {
    status: number;
    body: { id?: number; code?: string; processed?: boolean };
    /** The transaction the request targeted, when one exists after the call. */
    transactionId: number | null;
    /** Checks the mode-specific "nothing was written" guarantees after a rejection. */
    assertUntouched: () => Promise<void>;
}

/** Posts `body` through one of the three posting endpoints. */
async function post(mode: Mode, body: object): Promise<Attempt> {
    const key = `matrix-${mode}-${Date.now()}-${keySequence++}`;
    if (mode === "create-and-process") {
        const before = await counts();
        const res = await request(app)
            .post("/api/transactions/process")
            .set(HEADER, key)
            .send(body);
        return {
            status: res.status,
            body: res.body,
            transactionId: res.status === 201 ? res.body.id : null,
            assertUntouched: async () => expect(await counts()).toEqual(before),
        };
    }

    // The other two modes start from a stored draft.
    const draftBody = mode === "process" ? body : expense(scratch, 1, 0);
    const beforeDraft = await counts();
    const created = await request(app).post("/api/transactions").send(draftBody);
    if (mode === "process" && created.status !== 201) {
        // Rejected before there was anything to process: nothing may have been inserted.
        return {
            status: created.status,
            body: created.body,
            transactionId: null,
            assertUntouched: async () => expect(await counts()).toEqual(beforeDraft),
        };
    }
    expect(created.status).toBe(201);
    const id: number = created.body.id;
    const stored = await snapshot(id);
    const before = await counts();

    const res =
        mode === "process"
            ? await request(app).post(`/api/transactions/${id}/process`).set(HEADER, key)
            : await request(app)
                  .put(`/api/transactions/${id}/process`)
                  .set(HEADER, key)
                  .send({ ...body, id });
    return {
        status: res.status,
        body: res.body,
        transactionId: id,
        assertUntouched: async () => {
            expect(await snapshot(id)).toEqual(stored);
            expect(await counts()).toEqual(before);
        },
    };
}

interface Accepted {
    name: string;
    /** Builds the request body; may create the records the case needs. */
    build: () => Promise<{ body: object; expected: Array<[number, string]> }>;
}

interface Rejected {
    name: string;
    build: () => Promise<object>;
    status: number;
    code: string;
}

const A = (type: AccountType) => fixture[`${type}A`];
const B = (type: AccountType) => fixture[`${type}B`];
const sign = (value: string, delta: number) => (Number(value) + delta).toFixed(2);

function acceptedCases(): Accepted[] {
    const cases: Accepted[] = [];
    // Each case reads the starting balance when it builds, so earlier cases don't matter.
    const at = async (id: number) => (await latestBalances([id])).get(id)!;

    for (const type of ALL) {
        cases.push({
            name: `Expense paid from ${type}`,
            build: async () => ({
                body: expense(A(type)),
                expected: [[A(type), sign(await at(A(type)), type === "Credit" ? 12.34 : -12.34)]],
            }),
        });
    }
    for (const type of NON_CREDIT) {
        cases.push({
            name: `Income to ${type}`,
            build: async () => ({
                body: income(A(type)),
                expected: [[A(type), sign(await at(A(type)), 25.5)]],
            }),
        });
    }
    for (const from of NON_CREDIT) {
        for (const to of NON_CREDIT) {
            cases.push({
                name: `Transfer ${from} → ${to}`,
                build: async () => ({
                    body: transfer(A(from), B(to)),
                    expected: [
                        [A(from), sign(await at(A(from)), -25.5)],
                        [B(to), sign(await at(B(to)), 25.5)],
                    ],
                }),
            });
        }
    }
    for (const from of NON_CREDIT) {
        cases.push({
            name: `Credit_Payment ${from} → Credit`,
            build: async () => ({
                body: creditPayment(A(from), B("Credit")),
                expected: [
                    [A(from), sign(await at(A(from)), -25.5)],
                    [B("Credit"), sign(await at(B("Credit")), -25.5)],
                ],
            }),
        });
    }
    for (const type of ALL) {
        cases.push({
            name: `Refund to ${type}`,
            build: async () => {
                const original = await processedExpense(A(type));
                return {
                    body: refund(A(type), original),
                    expected: [
                        [A(type), sign(await at(A(type)), type === "Credit" ? -12.34 : 12.34)],
                    ],
                };
            },
        });
    }
    for (const type of ALL) {
        for (const amount of [0, 250]) {
            cases.push({
                name: `Init_Balance of ${amount} on a new ${type} account`,
                build: async () => {
                    const fresh = await makeAccount(`Matrix fresh ${type}`, type, null);
                    return {
                        body: initBalance(fresh, amount),
                        expected: [[fresh, amount.toFixed(2)]],
                    };
                },
            });
        }
    }
    return cases;
}

function rejectedCases(): Rejected[] {
    const cases: Rejected[] = [];
    const notAllowed = (name: string, build: () => Promise<object>) =>
        cases.push({ name, build, status: 400, code: "ACCOUNT_TYPE_NOT_ALLOWED" });

    notAllowed("Income to Credit", async () => income(A("Credit")));
    for (const from of ALL) {
        for (const to of ALL) {
            if (from !== "Credit" && to !== "Credit") continue;
            notAllowed(`Transfer ${from} → ${to}`, async () => transfer(A(from), B(to)));
        }
    }
    for (const from of ALL) {
        for (const to of ALL) {
            if (from !== "Credit" && to === "Credit") continue;
            notAllowed(`Credit_Payment ${from} → ${to}`, async () => creditPayment(A(from), B(to)));
        }
    }
    cases.push({
        name: "Transfer to the same account",
        build: async () => transfer(A("Debit"), A("Debit")),
        status: 400,
        code: "SAME_ACCOUNT",
    });
    cases.push({
        name: "Credit_Payment to the same account",
        build: async () => creditPayment(A("Credit"), A("Credit")),
        status: 400,
        code: "SAME_ACCOUNT",
    });
    for (const type of ALL) {
        cases.push({
            name: `Init_Balance on a ${type} account that already has a balance`,
            build: async () => initBalance(A(type), 50),
            status: 400,
            code: "BALANCE_ALREADY_INITIALIZED",
        });
    }
    return cases;
}

beforeAll(async () => {
    for (const type of ALL) {
        fixture[`${type}A`] = await makeAccount(`Matrix ${type} A`, type, START);
        fixture[`${type}B`] = await makeAccount(`Matrix ${type} B`, type, START);
    }
    scratch = await makeAccount("Matrix scratch draft", "Debit", START);
});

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
        await prisma.$disconnect();
    }
});

describe.each(MODES)("posting matrix through %s", (mode) => {
    test.each(acceptedCases().map((c) => [c.name, c] as const))(
        "posts %s",
        async (_name, testCase) => {
            const { body, expected } = await testCase.build();
            const everyAccount = [...accountIds];
            const before = await latestBalances(everyAccount);
            const balanceRows = await prisma.balance.count();

            const attempt = await post(mode, body);
            expect(attempt.status).toBe(mode === "update-and-process" ? 200 : 201);
            expect(attempt.body.processed).toBe(true);

            const id = attempt.transactionId!;
            const rows = await prisma.balance.findMany({ where: { transactionId: id } });
            expect(rows.map((row) => row.accountId).sort()).toEqual(
                expected.map(([accountId]) => accountId).sort(),
            );
            expect(await prisma.balance.count()).toBe(balanceRows + expected.length);

            // The posted accounts moved by exactly the matrix delta; every other account,
            // including the draft's original scratch account, is untouched.
            const after = await latestBalances(everyAccount);
            const want = new Map(before);
            for (const [accountId, value] of expected) want.set(accountId, value);
            expect(after).toEqual(want);
        },
    );

    test.each(rejectedCases().map((c) => [c.name, c] as const))(
        "rejects %s",
        async (_name, testCase) => {
            const body = await testCase.build();
            const before = await latestBalances([...accountIds]);
            const balanceRows = await prisma.balance.count();

            const attempt = await post(mode, body);
            expect(attempt.status).toBe(testCase.status);
            expect(attempt.body.code).toBe(testCase.code);
            await attempt.assertUntouched();
            if (attempt.transactionId !== null) {
                expect(
                    await prisma.balance.count({ where: { transactionId: attempt.transactionId } }),
                ).toBe(0);
            }
            expect(await prisma.balance.count()).toBe(balanceRows);
            expect(await latestBalances([...accountIds])).toEqual(before);
        },
    );
});
