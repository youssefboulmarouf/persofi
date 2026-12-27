import { createHash } from "crypto";
import { DbClient } from "../utilities/BaseService";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { TransactionJson } from "./TransactionJson";

// Idempotency for transaction writes (TASKS_RELEASE_1.md R1-07, R1-09-A). A completed keyed write
// stores one IdempotencyRecord in the same database transaction as the write. Repeating the key
// with the same request replays the stored result; any other request with that key is a 409.

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_KEY_REUSED = "IDEMPOTENCY_KEY_REUSED";

export type IdempotentOperation =
    "CREATE" | "UPDATE" | "PROCESS" | "CREATE_PROCESS" | "UPDATE_PROCESS" | "ADD_RECURRING";

export interface IdempotentRequest {
    key: string;
    operation: IdempotentOperation;
    requestHash: string;
}

// The key column uses MySQL's default case-insensitive collation, which also ignores trailing
// spaces. Restricting the alphabet rules out the spacing cases; keys are case-insensitive.
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** Thrown when a concurrent request with the same key committed first. The caller replays it. */
export class IdempotencyRace extends Error {
    constructor(readonly key: string) {
        super(`A concurrent request with ${IDEMPOTENCY_HEADER} [${key}] committed first`);
        Object.setPrototypeOf(this, IdempotencyRace.prototype);
    }
}

export function parseIdempotencyKey(value: string | undefined, required: boolean): string | null {
    if (value === undefined || value === "") {
        BadRequestError.throwIf(
            required,
            `The ${IDEMPOTENCY_HEADER} header is required for this operation`,
            IDEMPOTENCY_HEADER,
        );
        return null;
    }
    BadRequestError.throwIf(
        !KEY_PATTERN.test(value),
        `${IDEMPOTENCY_HEADER} must be 1-64 characters of letters, digits, '.', '_', ':' or '-'`,
        IDEMPOTENCY_HEADER,
    );
    return value;
}

/**
 * Builds the keyed request. The hash covers the operation, the target id and the validated,
 * normalized payload: money as fixed 2-dp strings, object keys sorted, items in submitted order.
 * Client-supplied ids and the `processed` flag are ignored, since the server never trusts them.
 */
export function idempotentRequest(
    key: string,
    operation: IdempotentOperation,
    targetId: number | null,
    transaction: TransactionJson | null,
): IdempotentRequest {
    return keyedRequest(key, operation, {
        targetId,
        transaction: transaction && canonicalTransaction(transaction),
    });
}

/** The same for any validated, normalized contents (recurring payments, R1-23-F7). */
export function keyedRequest(
    key: string,
    operation: IdempotentOperation,
    contents: Record<string, unknown>,
): IdempotentRequest {
    const canonical = stableStringify({ operation, ...contents });
    return {
        key,
        operation,
        requestHash: createHash("sha256").update(canonical).digest("hex"),
    };
}

/** Whether two versions of a transaction would post the same: same fields, same set of items. */
export function sameContents(a: TransactionJson, b: TransactionJson): boolean {
    const contents = (transaction: TransactionJson) => {
        const { items, ...fields } = canonicalTransaction(transaction);
        return stableStringify({ ...fields, items: items.map(stableStringify).sort() });
    };
    return contents(a) === contents(b);
}

/**
 * Returns the transaction id a completed request with this key produced, or null for a new key.
 * Call it after the operation's posting locks are held, so a competing request with the same
 * key has either committed (and is visible under READ COMMITTED) or is still waiting.
 */
export async function findReplay(db: DbClient, request: IdempotentRequest): Promise<number | null> {
    return (await findRecord(db, request))?.transactionId ?? null;
}

/** The same for a write that created several transactions. Some may be deleted since. */
export async function findBatchReplay(
    db: DbClient,
    request: IdempotentRequest,
): Promise<number[] | null> {
    const record = await findRecord(db, request);
    return record && (record.transactionIds as number[]);
}

async function findRecord(db: DbClient, request: IdempotentRequest) {
    const record = await db.idempotencyRecord.findUnique({ where: { key: request.key } });
    if (!record) {
        return null;
    }
    ConflictError.throwIf(
        record.operation !== request.operation || record.requestHash !== request.requestHash,
        `${IDEMPOTENCY_HEADER} [${request.key}] was already used for a different request`,
        IDEMPOTENCY_KEY_REUSED,
    );
    return record;
}

/** Stores the completed request. Must run in the same database transaction as the write. */
export async function recordIdempotency(
    db: DbClient,
    request: IdempotentRequest,
    transactionId: number,
): Promise<void> {
    await createRecord(db, request, { transactionId });
}

/**
 * The same for a write that created several transactions. The record isn't tied to them, so it
 * stays when they are deleted and the key can't create them a second time (R1-23-F8).
 */
export async function recordBatchIdempotency(
    db: DbClient,
    request: IdempotentRequest,
    transactionIds: number[],
): Promise<void> {
    await createRecord(db, request, { transactionIds });
}

async function createRecord(
    db: DbClient,
    request: IdempotentRequest,
    result: { transactionId: number } | { transactionIds: number[] },
): Promise<void> {
    try {
        await db.idempotencyRecord.create({
            data: {
                key: request.key,
                operation: request.operation,
                requestHash: request.requestHash,
                ...result,
            },
        });
    } catch (error) {
        if ((error as { code?: string }).code === "P2002") {
            throw new IdempotencyRace(request.key);
        }
        throw error;
    }
}

function canonicalTransaction(transaction: TransactionJson) {
    return {
        date: transaction.getDate().toISOString(),
        type: transaction.getTransactionType(),
        notes: transaction.getNotes() ?? null,
        payAccountId: transaction.getPayAccountId(),
        counterpartyAccountId: transaction.getCounterpartyAccountId(),
        storeId: transaction.getStoreId(),
        personId: transaction.getPersonId(),
        refundOfId: transaction.getRefundOfId(),
        subtotal: transaction.getSubtotal().toFixed(2),
        taxTotal: transaction.getTaxTotal().toFixed(2),
        grandTotal: transaction.getGrandTotal().toFixed(2),
        amount: transaction.getAmount().toFixed(2),
        items: transaction.getItems().map((item) => ({
            description: item.getDescription() ?? null,
            quantity: item.getQuantity(),
            unitPrice: item.getUnitPrice().toFixed(2),
            lineTotal: item.getLineTotal().toFixed(2),
            variantId: item.getVariantId(),
            brandId: item.getBrandId(),
            categoryId: item.getCategoryId(),
        })),
    };
}

function stableStringify(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(",")}]`;
    }
    if (value !== null && typeof value === "object") {
        const entries = Object.keys(value as Record<string, unknown>)
            .sort()
            .map(
                (key) =>
                    `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
            );
        return `{${entries.join(",")}}`;
    }
    return JSON.stringify(value ?? null);
}
