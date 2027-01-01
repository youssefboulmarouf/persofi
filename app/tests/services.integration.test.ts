// Service-level tests for BalanceService, AccountService, and ProductService.
// Also verifies error response JSON shape across the API.

import request from "supertest";
import { app } from "../src/index";
import { PrismaClient } from "@prisma/client";
import { BalanceService } from "../src/balance/BalanceService";
import { disconnectLockObserver, waitForLockWait } from "./support/lockWaits";

const prisma = new PrismaClient();
const balanceService = new BalanceService();

// ─── Helpers ───────────────────────────────────────────────────────────────

async function createAccount(name: string, type: "Debit" | "Credit" | "Cash" | "Saving") {
    return prisma.account.create({
        data: { name, accountType: type, currency: "CAD", active: true },
    });
}

async function purgeAccount(id: number) {
    await prisma.balance.deleteMany({ where: { accountId: id } });
    await prisma.transactionItem.deleteMany({
        where: { transaction: { OR: [{ payAccountId: id }, { counterpartyAccountId: id }] } },
    });
    await prisma.transaction.deleteMany({
        where: { OR: [{ payAccountId: id }, { counterpartyAccountId: id }] },
    });
    await prisma.account.delete({ where: { id } }).catch(() => {});
}

// ─── BalanceService ─────────────────────────────────────────────────────────

describe("BalanceService", () => {
    let accountId: number;

    beforeAll(async () => {
        const acc = await createAccount("BalanceService Test", "Debit");
        accountId = acc.id;
    });

    afterAll(async () => {
        await purgeAccount(accountId);
    });

    it("getLatestBalanceOfAccount throws when account has no balance", async () => {
        await expect(balanceService.getLatestBalanceOfAccount(accountId)).rejects.toThrow(
            /try to initialize it first/i,
        );
    });

    it("getLatestBalanceOfAccount follows insertion order even when the latest row has an older date", async () => {
        // Insert the first row with a later date
        const oldTx = await prisma.transaction.create({
            data: {
                date: new Date("2023-06-01"),
                type: "Init_Balance",
                processed: true,
                counterpartyAccountId: accountId,
                subtotal: 0,
                taxTotal: 0,
                grandTotal: 0,
                amount: 100,
            },
        });
        await prisma.balance.create({
            data: { amount: 100, date: new Date("2023-06-01"), accountId, transactionId: oldTx.id },
        });

        // Insert a later row with an older date
        const newTx = await prisma.transaction.create({
            data: {
                date: new Date("2020-06-01"),
                type: "Init_Balance",
                processed: true,
                counterpartyAccountId: accountId,
                subtotal: 0,
                taxTotal: 0,
                grandTotal: 0,
                amount: 999,
            },
        });
        await prisma.balance.create({
            data: { amount: 999, date: new Date("2020-06-01"), accountId, transactionId: newTx.id },
        });

        const latest = await balanceService.getLatestBalanceOfAccount(accountId);
        expect(Number(latest.getAmount())).toBe(999);
    });

    it("updateAccountBalance creates a new row (append-only, never updates existing)", async () => {
        const countBefore = await prisma.balance.count({ where: { accountId } });

        // Manufacture a tx to satisfy the FK
        const tx = await prisma.transaction.create({
            data: {
                date: new Date(),
                type: "Init_Balance",
                processed: true,
                counterpartyAccountId: accountId,
                subtotal: 0,
                taxTotal: 0,
                grandTotal: 0,
                amount: 0,
            },
        });
        await balanceService.updateAccountBalance(500, new Date(), tx.id, accountId);

        const countAfter = await prisma.balance.count({ where: { accountId } });
        expect(countAfter).toBe(countBefore + 1);
    });

    it("getByAccountId returns all balance rows for an account", async () => {
        const rows = await balanceService.getByAccountId(accountId);
        // We've inserted 3 rows in this suite above
        expect(rows.length).toBeGreaterThanOrEqual(3);
        expect(rows.every((r) => r.getAccountId() === accountId)).toBe(true);
    });
});

// ─── AccountService – delete tied to transaction ─────────────────────────────

describe("Accounts API – delete account tied to a transaction", () => {
    let accountId: number;
    let txId: number;

    beforeAll(async () => {
        const acc = await createAccount("Locked Account", "Debit");
        accountId = acc.id;

        // Give it a balance (needed to create a transaction)
        const initTx = await prisma.transaction.create({
            data: {
                date: new Date(),
                type: "Init_Balance",
                processed: true,
                counterpartyAccountId: accountId,
                subtotal: 0,
                taxTotal: 0,
                grandTotal: 0,
                amount: 500,
            },
        });
        await prisma.balance.create({
            data: { amount: 500, date: new Date(), accountId, transactionId: initTx.id },
        });

        // Create a transaction linked to this account
        const txRes = await request(app).post("/api/transactions").send({
            date: new Date().toISOString(),
            type: "Expense",
            notes: "link",
            processed: false,
            payAccountId: accountId,
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: 10,
            taxTotal: 0,
            grandTotal: 10,
            amount: 0,
            items: [],
        });
        txId = txRes.body.id;
    });

    afterAll(async () => {
        // Order: items → transaction → balance → account
        await prisma.transactionItem.deleteMany({ where: { transactionId: txId } });
        await prisma.transaction.delete({ where: { id: txId } }).catch(() => {});
        await purgeAccount(accountId);
    });

    it("refuses an account with other transactions and deletes nothing", async () => {
        const stored = () =>
            Promise.all([
                prisma.account.findUnique({ where: { id: accountId } }),
                prisma.balance.findMany({ where: { accountId } }),
                prisma.transaction.findMany({
                    where: {
                        OR: [{ payAccountId: accountId }, { counterpartyAccountId: accountId }],
                    },
                    orderBy: { id: "asc" },
                }),
            ]);
        const before = await stored();
        expect(before[1]).toHaveLength(1);
        expect(before[2]).toHaveLength(2);
        const res = await request(app).delete(`/api/accounts/${accountId}`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_IN_USE");
        expect(await stored()).toEqual(before);
    });
});

describe("Accounts API – delete an unused account", () => {
    let id: number;
    let initId: number;

    // The way account setup does it: account, starting balance, process.
    beforeEach(async () => {
        const account = await request(app)
            .post("/api/accounts")
            .send({ id: 0, name: "Unused", accountType: "Debit", currency: "CAD", active: true });
        expect(account.status).toBe(201);
        id = account.body.id;
        const init = await request(app).post("/api/transactions").send({
            date: "2030-01-01T00:00:00.000Z",
            type: "Init_Balance",
            notes: "",
            processed: false,
            payAccountId: null,
            counterpartyAccountId: id,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: 0,
            taxTotal: 0,
            grandTotal: 0,
            amount: 250,
            items: [],
        });
        expect(init.status).toBe(201);
        initId = init.body.id;
        const processed = await request(app).post(`/api/transactions/${initId}/process`);
        expect(processed.status).toBe(201);
    });

    afterEach(async () => {
        await prisma.recurringPayment.deleteMany({ where: { payAccountId: id } });
        await purgeAccount(id);
    });

    const left = async () => ({
        account: await prisma.account.count({ where: { id } }),
        transactions: await prisma.transaction.count({ where: { id: initId } }),
        balances: await prisma.balance.count({ where: { accountId: id } }),
    });

    it("deletes it with its starting balance", async () => {
        expect(await left()).toEqual({ account: 1, transactions: 1, balances: 1 });
        const res = await request(app).delete(`/api/accounts/${id}`);
        expect(res.status).toBe(204);
        expect(await left()).toEqual({ account: 0, transactions: 0, balances: 0 });
        const again = await request(app).delete(`/api/accounts/${id}`);
        expect(again.status).toBe(404);
        expect(again.body.code).toBe("NOT_FOUND");
    });

    it("deletes one whose balance an earlier failed delete already removed", async () => {
        await prisma.balance.deleteMany({ where: { accountId: id } });
        expect((await request(app).delete(`/api/accounts/${id}`)).status).toBe(204);
        expect(await left()).toEqual({ account: 0, transactions: 0, balances: 0 });
    });

    it("refuses one a recurring payment uses and deletes nothing", async () => {
        await addRecurringPayment();
        const res = await request(app).delete(`/api/accounts/${id}`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_HAS_RECURRING_PAYMENTS");
        expect(await left()).toEqual({ account: 1, transactions: 1, balances: 1 });
    });

    const addRecurringPayment = (db: Pick<PrismaClient, "recurringPayment"> = prisma) =>
        db.recurringPayment.create({
            data: {
                name: "Gym",
                amount: 10,
                dayOfMonth: 1,
                startMonth: "2030-01",
                payAccountId: id,
            },
        });

    // An itemized expense, processed, so there is everything a refusal must leave alone.
    const addExpense = async () => {
        const created = await request(app)
            .post("/api/transactions")
            .send({
                date: "2030-01-15T00:00:00.000Z",
                type: "Expense",
                notes: "",
                processed: false,
                payAccountId: id,
                counterpartyAccountId: null,
                storeId: null,
                personId: null,
                refundOfId: null,
                subtotal: 10,
                taxTotal: 0,
                grandTotal: 10,
                amount: 0,
                items: [{ description: "Towel", quantity: 1, unitPrice: 10, lineTotal: 10 }],
            });
        expect(created.status).toBe(201);
        const processed = await request(app).post(`/api/transactions/${created.body.id}/process`);
        expect(processed.status).toBe(201);
    };

    /** Everything stored about the account. */
    const stored = async () => {
        const transaction = { OR: [{ payAccountId: id }, { counterpartyAccountId: id }] };
        const orderBy = { id: "asc" } as const;
        return {
            account: await prisma.account.findUniqueOrThrow({ where: { id } }),
            balances: await prisma.balance.findMany({ where: { accountId: id }, orderBy }),
            transactions: await prisma.transaction.findMany({ where: transaction, orderBy }),
            items: await prisma.transactionItem.findMany({ where: { transaction }, orderBy }),
            recurring: await prisma.recurringPayment.findMany({
                where: { payAccountId: id },
                orderBy,
            }),
        };
    };

    it("refuses one with both transactions and a recurring payment for the payment", async () => {
        await addExpense();
        await addRecurringPayment();
        const before = await stored();
        expect(before.account.active).toBe(true);
        expect(before.transactions.map((t) => t.processed)).toEqual([true, true]);
        expect(before.balances).toHaveLength(2);
        expect(before.items).toHaveLength(1);
        expect(before.recurring).toHaveLength(1);

        const res = await request(app).delete(`/api/accounts/${id}`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_HAS_RECURRING_PAYMENTS");
        expect(await stored()).toEqual(before);
    });

    it("is deactivated by changing only its flag, keeping edits made since", async () => {
        await addExpense();
        const refused = await request(app).delete(`/api/accounts/${id}`);
        expect(refused.body.code).toBe("ACCOUNT_IN_USE");
        // Another tab saves the account between the refusal and the deactivation.
        const edit = { id, name: "Renamed", accountType: "Saving", currency: "USD", active: true };
        expect((await request(app).put(`/api/accounts/${id}`).send(edit)).status).toBe(200);
        const before = await stored();

        const res = await request(app).put(`/api/accounts/${id}/deactivate`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ...edit, active: false });
        expect(await stored()).toEqual({
            ...before,
            account: { ...before.account, active: false },
        });
    });

    it("isn't deactivated when a recurring payment was added since the refusal", async () => {
        await addExpense();
        const refused = await request(app).delete(`/api/accounts/${id}`);
        expect(refused.body.code).toBe("ACCOUNT_IN_USE");
        await addRecurringPayment();
        const before = await stored();

        const res = await request(app).put(`/api/accounts/${id}/deactivate`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_HAS_RECURRING_PAYMENTS");
        expect(await stored()).toEqual(before);
        expect(before.account.active).toBe(true);
    });

    it("waits for a recurring payment being added and then isn't deactivated", async () => {
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        // Saving the payment locks its account through the foreign key.
        const adding = prisma.$transaction(async (tx) => {
            await addRecurringPayment(tx);
            held();
            await released;
        });
        await holding;
        const deactivating = request(app)
            .put(`/api/accounts/${id}/deactivate`)
            .then((r) => r);
        try {
            await waitForLockWait("Account");
        } finally {
            release();
        }
        await adding;
        const res = await deactivating;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_HAS_RECURRING_PAYMENTS");
        expect((await stored()).account.active).toBe(true);
        expect(await left()).toEqual({ account: 1, transactions: 1, balances: 1 });
    });

    it("answers 404 when deactivating one that doesn't exist", async () => {
        const res = await request(app).put("/api/accounts/999999999/deactivate");
        expect(res.status).toBe(404);
        expect(res.body.code).toBe("NOT_FOUND");
    });

    it("still refuses to delete the starting balance by itself", async () => {
        const res = await request(app).delete(`/api/transactions/${initId}`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("TRANSACTION_PROCESSED");
        expect(await left()).toEqual({ account: 1, transactions: 1, balances: 1 });
    });

    it("waits for a posting on the account and then refuses", async () => {
        let release!: () => void;
        let held!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = new Promise<void>((resolve) => (held = resolve));
        const posting = prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM Account WHERE id = ${id} FOR UPDATE`;
            await tx.transaction.create({
                data: {
                    date: new Date("2030-01-15T00:00:00.000Z"),
                    type: "Expense",
                    processed: false,
                    payAccountId: id,
                },
            });
            held();
            await released;
        });
        await holding;
        const deleting = request(app)
            .delete(`/api/accounts/${id}`)
            .then((r) => r);
        try {
            await waitForLockWait("Account");
        } finally {
            release();
        }
        await posting;
        const res = await deleting;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACCOUNT_IN_USE");
        expect(await left()).toEqual({ account: 1, transactions: 1, balances: 1 });
    });
});

// ─── ProductService ──────────────────────────────────────────────────────────

describe("Products API", () => {
    let categoryId: number;
    let productId: number;
    let variantId: number;

    beforeAll(async () => {
        // Need a category first
        const cat = await prisma.category.create({
            data: { name: `Test Cat ${Date.now()}`, active: true },
        });
        categoryId = cat.id;
    });

    afterAll(async () => {
        await prisma.productVariant.deleteMany({ where: { productId } }).catch(() => {});
        await prisma.product.delete({ where: { id: productId } }).catch(() => {});
        await prisma.category.delete({ where: { id: categoryId } }).catch(() => {});
    });

    it("POST /api/products → creates a product and returns 201", async () => {
        const res = await request(app)
            .post("/api/products")
            .send({ name: `Test Product ${Date.now()}`, categoryId, active: true });

        expect(res.status).toBe(201);
        expect(res.body.id).toBeDefined();
        productId = res.body.id;
    });

    it("GET /api/products/:id → returns the created product", async () => {
        const res = await request(app).get(`/api/products/${productId}`);
        expect(res.status).toBe(200);
        expect(res.body.id).toBe(productId);
    });

    it("GET /api/products/:id → returns 404 for unknown id", async () => {
        const res = await request(app).get("/api/products/999999");
        expect(res.status).toBe(404);
    });

    it("POST /api/variants → creates a variant for the product", async () => {
        const res = await request(app).post(`/api/variants`).send({
            productId,
            unitSize: 1.0,
            unitType: "Kg",
            description: "1kg bag",
            active: true,
        });

        expect(res.status).toBe(201);
        expect(res.body.productId).toBe(productId);
        variantId = res.body.id;
    });

    it("DELETE /api/products/:id → deletes product and cascades to variants", async () => {
        const deleteRes = await request(app).delete(`/api/products/${productId}`);
        expect(deleteRes.status).toBe(204);

        const variantInDb = await prisma.productVariant.findUnique({ where: { id: variantId } });
        expect(variantInDb).toBeNull();
    });
});

// ─── CategoryService ──────────────────────────────────────────────────────────

describe("Categories API", () => {
    let parentId: number;
    let childId: number;

    afterAll(async () => {
        await prisma.category.delete({ where: { id: childId } }).catch(() => {});
        await prisma.category.delete({ where: { id: parentId } }).catch(() => {});
    });

    it("POST /api/categories → creates a parent category", async () => {
        const res = await request(app)
            .post("/api/categories")
            .send({ name: `Parent Cat ${Date.now()}`, active: true });

        expect(res.status).toBe(201);
        parentId = res.body.id;
    });

    it("POST /api/categories → creates a child category with parentCategoryId", async () => {
        const res = await request(app)
            .post("/api/categories")
            .send({ name: `Child Cat ${Date.now()}`, parentCategoryId: parentId, active: true });

        expect(res.status).toBe(201);
        expect(res.body.parentCategoryId).toBe(parentId);
        childId = res.body.id;
    });

    it("GET /api/categories/:id → returns 404 for unknown id", async () => {
        const res = await request(app).get("/api/categories/999999");
        expect(res.status).toBe(404);
    });
});

// ─── Error Response Shape ─────────────────────────────────────────────────────

describe("API Error Response Shape", () => {
    it("400 responses include { name, message } body", async () => {
        const res = await request(app).post("/api/transactions").send({
            date: new Date().toISOString(),
            type: "Expense",
            notes: "bad",
            processed: false,
            payAccountId: null, // invalid — triggers 400
            counterpartyAccountId: null,
            storeId: null,
            personId: null,
            refundOfId: null,
            subtotal: 10,
            taxTotal: 0,
            grandTotal: 10,
            amount: 0,
            items: [],
        });

        expect(res.status).toBe(400);
        expect(res.body).toHaveProperty("name");
        expect(res.body).toHaveProperty("message");
        expect(typeof res.body.name).toBe("string");
        expect(typeof res.body.message).toBe("string");
    });

    it("404 responses include { name, message } body", async () => {
        const res = await request(app).get("/api/accounts/999999");
        expect(res.status).toBe(404);
        expect(res.body).toHaveProperty("name");
        expect(res.body).toHaveProperty("message");
    });

    it("500 responses include { name, message } body", async () => {
        // Deleting a balance that doesn't exist is an unexpected database error.
        const res = await request(app).delete("/api/balances/999999999");
        expect(res.status).toBe(500);
        expect(res.body).toHaveProperty("name");
        expect(res.body).toHaveProperty("message");
    });
});

afterAll(async () => {
    await disconnectLockObserver();
    await prisma.$disconnect();
});
