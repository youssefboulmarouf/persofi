import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/index";
import { BalanceService } from "../src/balance/BalanceService";
import { TransactionProcessorService } from "../src/transaction/TransactionProcessorService";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
const accountIds: number[] = [];
const initial = 500;

async function makeAccount(name: string): Promise<number> {
    const account = await prisma.account.create({
        data: { name, accountType: "Debit", currency: "CAD", active: true },
    });
    accountIds.push(account.id);
    const transaction = await prisma.transaction.create({
        data: {
            date: new Date(),
            type: "Init_Balance",
            processed: true,
            counterpartyAccountId: account.id,
            amount: initial,
        },
    });
    await prisma.balance.create({
        data: {
            accountId: account.id,
            transactionId: transaction.id,
            amount: initial,
            date: new Date(),
        },
    });
    return account.id;
}

async function draft(
    type: string,
    payAccountId: number,
    counterpartyAccountId: number | null,
    amount: number,
) {
    return prisma.transaction.create({
        data: {
            date: new Date(),
            type,
            processed: false,
            payAccountId,
            counterpartyAccountId,
            amount: type === "Transfer" ? amount : 0,
            subtotal: type === "Expense" ? amount : 0,
            taxTotal: 0,
            grandTotal: type === "Expense" ? amount : 0,
        },
    });
}

function processRequest(transactionId: number) {
    return request(app)
        .post(`/api/transactions/${transactionId}/process`)
        .then((res) => res);
}

/**
 * Pauses the next posting inside its database transaction, after lockForPosting has taken its
 * row and account locks and before it reads any balance. Call `release` to let it finish.
 */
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

async function latest(accountId: number): Promise<string> {
    const row = await prisma.balance.findFirstOrThrow({
        where: { accountId },
        orderBy: { id: "desc" },
    });
    return row.amount!.toFixed(2);
}

let firstAccount: number;
let secondAccount: number;

beforeAll(async () => {
    firstAccount = await makeAccount("Concurrency A");
    secondAccount = await makeAccount("Concurrency B");
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    // Disconnect even if cleanup fails, so Jest can exit and report the failure.
    try {
        await prisma.balance.deleteMany({ where: { accountId: { in: accountIds } } });
        await prisma.transactionItem.deleteMany({
            where: {
                transaction: {
                    OR: [
                        { payAccountId: { in: accountIds } },
                        { counterpartyAccountId: { in: accountIds } },
                    ],
                },
            },
        });
        await prisma.transaction.deleteMany({
            where: {
                OR: [
                    { payAccountId: { in: accountIds } },
                    { counterpartyAccountId: { in: accountIds } },
                ],
            },
        });
        await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    } finally {
        await disconnectLockObserver();
        await prisma.$disconnect();
    }
});

describe("atomic and concurrent posting", () => {
    it("rolls back the claim and first transfer leg when the second leg fails", async () => {
        const beforeA = await latest(firstAccount);
        const beforeB = await latest(secondAccount);
        const transaction = await draft("Transfer", firstAccount, secondAccount, 25);
        const realWrite = BalanceService.prototype.updateAccountBalance;
        let calls = 0;
        jest.spyOn(BalanceService.prototype, "updateAccountBalance").mockImplementation(
            async function (this: BalanceService, ...args) {
                calls++;
                if (calls === 2) throw new Error("second leg failure");
                return realWrite.apply(this, args);
            },
        );

        const response = await request(app).post(`/api/transactions/${transaction.id}/process`);
        expect(response.status).toBe(500);
        expect(await prisma.balance.count({ where: { transactionId: transaction.id } })).toBe(0);
        expect(
            (await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } }))
                .processed,
        ).toBe(false);
        expect(await latest(firstAccount)).toBe(beforeA);
        expect(await latest(secondAccount)).toBe(beforeB);
    });

    it("applies only one posting for parallel requests on one draft", async () => {
        const before = Number(await latest(firstAccount));
        const transaction = await draft("Expense", firstAccount, null, 11);
        const results = await Promise.all(
            Array.from({ length: 6 }, () =>
                request(app).post(`/api/transactions/${transaction.id}/process`),
            ),
        );
        expect(results.filter((result) => result.status === 201)).toHaveLength(1);
        expect(results.filter((result) => result.status === 409)).toHaveLength(5);
        expect(
            results
                .filter((result) => result.status === 409)
                .every((result) => result.body.code === "TRANSACTION_PROCESSED"),
        ).toBe(true);
        expect(await prisma.balance.count({ where: { transactionId: transaction.id } })).toBe(1);
        expect(await latest(firstAccount)).toBe((before - 11).toFixed(2));
    });

    it("serializes two expenses on the same account and keeps both effects", async () => {
        const before = Number(await latest(firstAccount));
        const [first, second] = [
            await draft("Expense", firstAccount, null, 3),
            await draft("Expense", firstAccount, null, 4),
        ];
        const held = holdFirstPosting();

        const firstResult = processRequest(first.id);
        await held.holding;
        // The first posting holds the account lock; the second must queue on it, not read
        // the same latest balance.
        const secondResult = processRequest(second.id);
        try {
            await waitForLockWait("Account");
        } finally {
            held.release();
        }

        const results = await Promise.all([firstResult, secondResult]);
        expect(results.map((result) => result.status)).toEqual([201, 201]);
        expect(await latest(firstAccount)).toBe((before - 7).toFixed(2));
        for (const transaction of [first, second]) {
            expect(await prisma.balance.count({ where: { transactionId: transaction.id } })).toBe(
                1,
            );
            expect(
                (await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } }))
                    .processed,
            ).toBe(true);
        }
    });

    it("serializes opposite-direction transfers without deadlock or lost balances", async () => {
        const beforeA = Number(await latest(firstAccount));
        const beforeB = Number(await latest(secondAccount));
        const [aToB, bToA] = [
            await draft("Transfer", firstAccount, secondAccount, 17),
            await draft("Transfer", secondAccount, firstAccount, 9),
        ];
        const held = holdFirstPosting();

        const firstResult = processRequest(aToB.id);
        await held.holding;
        // Both lock accounts in ascending id order, so B→A queues behind A→B instead of
        // holding B while waiting for A.
        const secondResult = processRequest(bToA.id);
        try {
            await waitForLockWait("Account");
        } finally {
            held.release();
        }

        const results = await Promise.all([firstResult, secondResult]);
        expect(results.map((result) => result.status)).toEqual([201, 201]);
        expect(results.map((result) => result.body.code)).toEqual([undefined, undefined]);
        expect(await latest(firstAccount)).toBe((beforeA - 8).toFixed(2));
        expect(await latest(secondAccount)).toBe((beforeB + 8).toFixed(2));
        for (const transaction of [aToB, bToA]) {
            expect(await prisma.balance.count({ where: { transactionId: transaction.id } })).toBe(
                2,
            );
        }
    });

    it("processes the updated account when an account edit holds the transaction row", async () => {
        const transaction = await draft("Expense", firstAccount, null, 7);
        const beforeA = await latest(firstAccount);
        const beforeB = Number(await latest(secondAccount));
        let releaseUpdate!: () => void;
        let updateLocked!: () => void;
        const release = new Promise<void>((resolve) => (releaseUpdate = resolve));
        const locked = new Promise<void>((resolve) => (updateLocked = resolve));

        const update = prisma.$transaction(
            async (tx) => {
                await tx.transaction.update({
                    where: { id: transaction.id },
                    data: { payAccountId: secondAccount },
                });
                updateLocked();
                await release;
            },
            { timeout: 15000 },
        );
        await locked;
        const process = request(app)
            .post(`/api/transactions/${transaction.id}/process`)
            .then((res) => res);
        try {
            await waitForLockWait();
        } finally {
            releaseUpdate();
        }
        await update;
        expect((await process).status).toBe(201);
        expect(await latest(firstAccount)).toBe(beforeA);
        expect(await latest(secondAccount)).toBe((beforeB - 7).toFixed(2));
    });

    it("keeps processed items when delete waits for a concurrent process", async () => {
        const transaction = await draft("Expense", firstAccount, null, 8);
        await prisma.transactionItem.create({
            data: {
                transactionId: transaction.id,
                description: "keep this item",
                quantity: 1,
                unitPrice: 8,
                lineTotal: 8,
            },
        });
        let releaseWrite!: () => void;
        let writeStarted!: () => void;
        const release = new Promise<void>((resolve) => (releaseWrite = resolve));
        const started = new Promise<void>((resolve) => (writeStarted = resolve));
        const realWrite = BalanceService.prototype.updateAccountBalance;
        jest.spyOn(BalanceService.prototype, "updateAccountBalance").mockImplementation(
            async function (this: BalanceService, ...args) {
                writeStarted();
                await release;
                return realWrite.apply(this, args);
            },
        );

        const process = request(app)
            .post(`/api/transactions/${transaction.id}/process`)
            .then((res) => res);
        await started;
        const deletion = request(app)
            .delete(`/api/transactions/${transaction.id}`)
            .then((res) => res);
        try {
            await waitForLockWait();
        } finally {
            releaseWrite();
        }
        expect((await process).status).toBe(201);
        expect((await deletion).status).toBe(409);
        expect(
            await prisma.transactionItem.count({ where: { transactionId: transaction.id } }),
        ).toBe(1);
        expect(
            (await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } }))
                .processed,
        ).toBe(true);
    });

    it("returns 409 after a real lock wait timeout without applying balances", async () => {
        const transaction = await draft("Expense", firstAccount, null, 3);
        let releaseLock!: () => void;
        let lockHeld!: () => void;
        const release = new Promise<void>((resolve) => (releaseLock = resolve));
        const held = new Promise<void>((resolve) => (lockHeld = resolve));
        const holder = prisma.$transaction(
            async (tx) => {
                await tx.$queryRaw`SELECT id FROM \`Transaction\` WHERE id = ${transaction.id} FOR UPDATE`;
                lockHeld();
                await release;
            },
            { timeout: 15000 },
        );
        await held;
        try {
            const processing = request(app)
                .post(`/api/transactions/${transaction.id}/process`)
                .then((res) => res);
            await waitForLockWait();
            const result = await processing;
            expect(result.status).toBe(409);
            expect(result.body.code).toBe("POSTING_CONFLICT");
            expect(result.body.message).toMatch(/retry/i);
            expect(await prisma.balance.count({ where: { transactionId: transaction.id } })).toBe(
                0,
            );
            expect(
                (await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } }))
                    .processed,
            ).toBe(false);
        } finally {
            releaseLock();
            await holder;
        }
    }, 20000);
});
