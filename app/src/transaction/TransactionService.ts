import { BaseService, DbClient } from "../utilities/BaseService";
import { TransactionJson } from "./TransactionJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import { TransactionItemService } from "../transaction-item/TransactionItemService";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { TransactionProcessorService } from "./TransactionProcessorService";
import { TransactionValidator } from "./TransactionValidator";
import { AccountJson } from "../account/AccountJson";
import { postingAccountIds } from "./BalanceEffects";
import { assertTransactionReferencesExist } from "./TransactionReferences";
import { lockForPosting, runPosting } from "./PostingLocks";
import { assertRefundAllowed, getRefundableAmount } from "./RefundRules";
import { Money } from "../utilities/Money";
import {
    findReplay,
    IdempotencyRace,
    idempotentRequest,
    IdempotentRequest,
    recordIdempotency,
    sameContents,
} from "./Idempotency";

// Processed transactions are immutable: update, delete and re-process all answer with this code.
const TRANSACTION_PROCESSED = "TRANSACTION_PROCESSED";
// The stored draft is not the one the client confirmed (R1-22).
const TRANSACTION_CHANGED = "TRANSACTION_CHANGED";

export interface WriteResult {
    transaction: TransactionJson;
    /** True when an Idempotency-Key matched a completed request and nothing was written. */
    replayed: boolean;
}

export class TransactionService extends BaseService {
    private readonly transactionItemService: TransactionItemService;
    private readonly transactionProcessor: TransactionProcessorService;

    constructor() {
        super(TransactionService.name);
        this.transactionItemService = new TransactionItemService();
        this.transactionProcessor = new TransactionProcessorService();
    }

    async get(): Promise<TransactionJson[]> {
        this.logger.log(`Get all Transactions`);
        return (
            await this.prisma.transaction.findMany({
                include: { items: true },
                // Newest first (D9). Same-day transactions: the later one first, by id.
                orderBy: [{ date: "desc" }, { id: "desc" }],
            })
        ).map((data) => TransactionJson.from(data, "stored"));
    }

    async getById(id: number): Promise<TransactionJson> {
        this.logger.log(`Get transaction by [id:${id}]`);

        const data = await this.prisma.transaction.findUnique({
            where: { id },
            include: { items: true },
        });

        NotFoundError.throwIf(!data, `Transaction with [id:${id}] not found`);

        return TransactionJson.from(data, "stored");
    }

    async getRefundable(id: number) {
        this.logger.log(`Get refundable amount of transaction [id:${id}]`);
        const refundable = await getRefundableAmount(this.prisma, id);
        return {
            transactionId: refundable.transactionId,
            grandTotal: Money.serialize(refundable.grandTotal),
            refunded: Money.serialize(refundable.refunded),
            remaining: Money.serialize(refundable.remaining),
        };
    }

    /** Save Draft for a new transaction. */
    async create(transaction: TransactionJson, key: string | null = null): Promise<WriteResult> {
        this.logger.log(`Create new transaction`, transaction);
        TransactionValidator.validate(transaction);
        return this.write(
            key === null ? null : idempotentRequest(key, "CREATE", null, transaction),
            async () => undefined,
            (tx) => this.insertDraft(tx, transaction),
        );
    }

    /** Save Draft for an existing, unprocessed transaction. */
    async update(
        transactionId: number,
        transaction: TransactionJson,
        key: string | null = null,
    ): Promise<WriteResult> {
        this.assertWritable(transactionId, transaction);
        return this.write(
            key === null ? null : idempotentRequest(key, "UPDATE", transactionId, transaction),
            (tx) => lockForPosting(tx, { transactionId }),
            async (tx) => {
                await this.replaceDraft(tx, transactionId, transaction);
                return transactionId;
            },
        );
    }

    /**
     * Processes a stored draft. With `expected`, the draft as the user saw it, a draft edited
     * since then is rejected instead of posting something the user never confirmed.
     */
    async processTransaction(
        transactionId: number,
        key: string | null = null,
        expected: TransactionJson | null = null,
    ): Promise<WriteResult> {
        BadRequestError.throwIf(
            expected !== null && expected.getId() !== transactionId,
            `Transaction id mismatch`,
            "expected.id",
        );
        return this.write(
            key === null ? null : idempotentRequest(key, "PROCESS", transactionId, expected),
            (tx) => lockForPosting(tx, { transactionId }),
            async (tx) => {
                await this.postStored(tx, transactionId, expected);
                return transactionId;
            },
        );
    }

    /** Save & Process for a new transaction: insert and post in one database transaction. */
    async createAndProcess(transaction: TransactionJson, key: string): Promise<WriteResult> {
        this.logger.log(`Create and process transaction`, transaction);
        TransactionValidator.validate(transaction);
        return this.write(
            idempotentRequest(key, "CREATE_PROCESS", null, transaction),
            // The new row doesn't exist yet, so the accounts and original come from the payload.
            (tx) =>
                lockForPosting(tx, {
                    accountIds: postingAccountIds(transaction),
                    refundOfId: transaction.getRefundOfId(),
                }),
            async (tx) => {
                const id = await this.insertDraft(tx, transaction);
                await this.postStored(tx, id);
                return id;
            },
        );
    }

    /**
     * Save & Process for an existing draft: replace and post in one database transaction. If
     * posting fails, the draft keeps its previous stored contents.
     */
    async updateAndProcess(
        transactionId: number,
        transaction: TransactionJson,
        key: string,
    ): Promise<WriteResult> {
        this.assertWritable(transactionId, transaction);
        return this.write(
            idempotentRequest(key, "UPDATE_PROCESS", transactionId, transaction),
            // Locks the stored accounts (read under the row lock) and the new ones together.
            (tx) =>
                lockForPosting(tx, {
                    transactionId,
                    accountIds: postingAccountIds(transaction),
                    refundOfId: transaction.getRefundOfId(),
                }),
            async (tx) => {
                await this.replaceDraft(tx, transactionId, transaction);
                await this.postStored(tx, transactionId);
                return transactionId;
            },
        );
    }

    /**
     * Runs one write in a posting transaction: `lock` first, then the idempotency replay check,
     * then `work`, then the idempotency record. Any failure rolls all of it back, so a failed
     * request never consumes its key.
     */
    private async write(
        request: IdempotentRequest | null,
        lock: (tx: DbClient) => Promise<void>,
        work: (tx: DbClient) => Promise<number>,
    ): Promise<WriteResult> {
        let outcome: { transactionId: number; replayed: boolean };
        try {
            outcome = await runPosting(async (tx) => {
                await lock(tx);
                if (request) {
                    const replayedId = await findReplay(tx, request);
                    if (replayedId !== null) {
                        return { transactionId: replayedId, replayed: true };
                    }
                }
                const transactionId = await work(tx);
                if (request) {
                    await recordIdempotency(tx, request, transactionId);
                }
                return { transactionId, replayed: false };
            });
        } catch (error) {
            if (!(error instanceof IdempotencyRace) || !request) {
                throw error;
            }
            // Our attempt rolled back; answer as the committed request with the same key.
            const replayedId = await findReplay(this.prisma, request);
            if (replayedId === null) {
                throw error;
            }
            outcome = { transactionId: replayedId, replayed: true };
        }
        return {
            transaction: await this.getById(outcome.transactionId),
            replayed: outcome.replayed,
        };
    }

    private assertWritable(transactionId: number, transaction: TransactionJson): void {
        TransactionValidator.validate(transaction);
        BadRequestError.throwIf(
            transactionId != transaction.getId(),
            `Transaction id mismatch`,
            "id",
        );
    }

    /** Validates and inserts a draft inside the caller's runPosting transaction; returns its id. */
    async createDraftIn(tx: DbClient, transaction: TransactionJson): Promise<number> {
        TransactionValidator.validate(transaction);
        return this.insertDraft(tx, transaction);
    }

    private async insertDraft(db: DbClient, transaction: TransactionJson): Promise<number> {
        await assertTransactionReferencesExist(db, transaction);
        await assertRefundAllowed(db, transaction);

        this.logger.log(`Inserting transaction`);
        // Nested create: the transaction and its items are inserted in one statement batch.
        const data = await db.transaction.create({
            data: {
                date: transaction.getDate(),
                type: transaction.getTransactionType(),
                notes: transaction.getNotes(),
                payAccountId: transaction.getPayAccountId(),
                counterpartyAccountId: transaction.getCounterpartyAccountId(),
                storeId: transaction.getStoreId(),
                refundOfId: transaction.getRefundOfId(),
                personId: transaction.getPersonId(),
                subtotal: transaction.getSubtotal(),
                taxTotal: transaction.getTaxTotal(),
                grandTotal: transaction.getGrandTotal(),
                amount: transaction.getAmount(),
                processed: false,
                items: {
                    create: transaction.getItems().map((it) => ({
                        description: it.getDescription(),
                        quantity: it.getQuantity(),
                        unitPrice: it.getUnitPrice(),
                        lineTotal: it.getLineTotal(),
                        variantId: it.getVariantId(),
                        brandId: it.getBrandId(),
                        categoryId: it.getCategoryId(),
                    })),
                },
            },
        });
        this.logger.log(`Transaction inserted successfully [id=${data.id}]`);
        return data.id;
    }

    private async replaceDraft(
        db: DbClient,
        transactionId: number,
        transaction: TransactionJson,
    ): Promise<void> {
        await assertTransactionReferencesExist(db, transaction);
        await assertRefundAllowed(db, transaction);

        // Conditional on the stored state (never the request's `processed` flag), and it never
        // writes `processed`, so a concurrent process can't be undone by this update.
        const { count } = await db.transaction.updateMany({
            data: {
                date: transaction.getDate(),
                type: transaction.getTransactionType(),
                notes: transaction.getNotes(),
                payAccountId: transaction.getPayAccountId(),
                counterpartyAccountId: transaction.getCounterpartyAccountId(),
                storeId: transaction.getStoreId(),
                refundOfId: transaction.getRefundOfId(),
                personId: transaction.getPersonId(),
                subtotal: transaction.getSubtotal(),
                taxTotal: transaction.getTaxTotal(),
                grandTotal: transaction.getGrandTotal(),
                amount: transaction.getAmount(),
            },
            where: { id: transactionId, processed: false },
        });
        if (count === 0) {
            const exists = await db.transaction.count({ where: { id: transactionId } });
            NotFoundError.throwIf(!exists, `Transaction with [id:${transactionId}] not found`);
            ConflictError.throwIf(
                true,
                `Transaction is processed. Cannot be updated.`,
                TRANSACTION_PROCESSED,
            );
        }

        await this.transactionItemService.deleteByTransactionId(transactionId, db);
        await this.transactionItemService.createManyForTrnasaction(
            transactionId,
            transaction.getItems(),
            db,
        );
    }

    /**
     * Posts a stored draft: validate, check refund limits, claim it, apply balance effects.
     * The caller holds the lockForPosting locks for it (its row, any original, its accounts).
     */
    private async postStored(
        tx: DbClient,
        transactionId: number,
        expected: TransactionJson | null = null,
    ): Promise<void> {
        const stored = await tx.transaction.findUniqueOrThrow({
            where: { id: transactionId },
            include: { items: true },
        });
        const transaction = TransactionJson.from(stored, "stored");
        if (!stored.processed) {
            // Read under the draft's row lock, so it can't change between this check and posting.
            ConflictError.throwIf(
                expected !== null && !sameContents(expected, transaction),
                "This draft was changed after you last saw it, so it was not processed. " +
                    "Check it, then process it again.",
                TRANSACTION_CHANGED,
            );
            // Stored drafts may predate current rules or come from a restore; never trust them.
            TransactionValidator.validate(transaction);
            // Authoritative refund check: lockForPosting holds the original expense's row lock.
            // It runs before the claim so the refund's own row isn't counted as processed.
            await assertRefundAllowed(tx, transaction);
        }
        const { count } = await tx.transaction.updateMany({
            where: { id: transactionId, processed: false },
            data: { processed: true },
        });
        ConflictError.throwIf(
            count === 0,
            `Transaction with [id=${transactionId}] is already processed. Cannot be processed again.`,
            TRANSACTION_PROCESSED,
        );

        const accounts = new Map<number, AccountJson>();
        for (const accountId of postingAccountIds(transaction)) {
            const account = await tx.account.findUnique({ where: { id: accountId } });
            NotFoundError.throwIf(!account, `Account with [id:${accountId}] not found`);
            accounts.set(accountId, AccountJson.from(account));
        }
        await this.transactionProcessor.process(transaction, accounts, tx);
    }

    async delete(id: number) {
        this.logger.log(`Delete transaction with [id=${id}]`);
        await runPosting(async (tx) => {
            await lockForPosting(tx, { transactionId: id });
            const stored = await tx.transaction.findUniqueOrThrow({ where: { id } });
            ConflictError.throwIf(
                stored.processed,
                `Transaction is processed. Cannot be deleted.`,
                TRANSACTION_PROCESSED,
            );
            await this.transactionItemService.deleteByTransactionId(id, tx);
            await tx.transaction.delete({ where: { id } });
        });
    }
}
