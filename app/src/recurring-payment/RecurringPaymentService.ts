import { Prisma, RecurringPayment } from "@prisma/client";
import { BaseService, DbClient } from "../utilities/BaseService";
import { Money } from "../utilities/Money";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import NotFoundError from "../utilities/errors/NotFoundError";
import {
    findBatchReplay,
    IdempotencyRace,
    IdempotentRequest,
    keyedRequest,
    recordBatchIdempotency,
} from "../transaction/Idempotency";
import { runPosting } from "../transaction/PostingLocks";
import { TransactionJson } from "../transaction/TransactionJson";
import { TransactionService } from "../transaction/TransactionService";
import { chargeDay, dueMonths, isDue, parseMonth, startMonthOnResume } from "./DueMonths";
import {
    draftFor,
    DuePaymentJson,
    parseId,
    parsePositiveMoney,
    RecurringPaymentInput,
    RecurringPaymentJson,
    revisionOf,
    toRecurringPaymentJson,
} from "./RecurringPaymentJson";

const ADDED = "ADDED";
const SKIPPED = "SKIPPED";

/** The month was already added or skipped, here or in another tab. */
const MONTH_RECORDED = "RECURRING_MONTH_RECORDED";
/** Paused, or its schedule changed, since the client listed it. */
const NOT_DUE = "RECURRING_NOT_DUE";
/** Its account, day or another setting changed since the client listed it. */
const PAYMENT_CHANGED = "RECURRING_PAYMENT_CHANGED";
const ACCOUNT_INACTIVE = "RECURRING_ACCOUNT_INACTIVE";
/** A repeated add whose drafts are no longer all there. */
const DRAFTS_DELETED = "RECURRING_DRAFTS_DELETED";

export interface DueSelection {
    recurringPaymentId: number;
    month: string;
    amount: Prisma.Decimal;
    /** From the due list the user chose from. */
    revision: string;
}

const parseRevision = (value: unknown, field: string): string =>
    typeof value === "string" && value !== ""
        ? value
        : BadRequestError.reject("The revision from the due list is required", field);

export function parseSelections(value: unknown): DueSelection[] {
    if (!Array.isArray(value) || value.length === 0) {
        return BadRequestError.reject("Choose at least one payment", "payments");
    }
    const seen = new Set<string>();
    return value.map((entry, index) => {
        const path = `payments[${index}]`;
        const selection = {
            recurringPaymentId: parseId(entry?.recurringPaymentId, `${path}.recurringPaymentId`),
            month: parseMonth(entry?.month, `${path}.month`),
            amount: parsePositiveMoney(entry?.amount, `${path}.amount`),
            revision: parseRevision(entry?.revision, `${path}.revision`),
        };
        const key = `${selection.recurringPaymentId} ${selection.month}`;
        BadRequestError.throwIf(seen.has(key), "The same month is listed twice", path);
        seen.add(key);
        return selection;
    });
}

export class RecurringPaymentService extends BaseService {
    private readonly transactionService: TransactionService;

    constructor() {
        super(RecurringPaymentService.name);
        this.transactionService = new TransactionService();
    }

    async get(): Promise<RecurringPaymentJson[]> {
        this.logger.log(`Get all recurring payments`);
        const payments = await this.prisma.recurringPayment.findMany({
            include: { occurrences: { where: { status: SKIPPED }, orderBy: { month: "asc" } } },
            orderBy: [{ name: "asc" }, { id: "asc" }],
        });
        return payments.map(({ occurrences, ...payment }) =>
            toRecurringPaymentJson(
                payment,
                occurrences.map((o) => o.month).filter((month) => month >= payment.startMonth),
            ),
        );
    }

    async create(input: RecurringPaymentInput): Promise<RecurringPaymentJson> {
        this.logger.log(`Create recurring payment`);
        return this.inTransaction(async (tx) => {
            await this.assertReferencesExist(tx, input);
            return this.json(tx, await tx.recurringPayment.create({ data: input }));
        });
    }

    /** Changes future drafts only; drafts and transactions already created stay as they are. */
    async update(id: number, input: RecurringPaymentInput): Promise<RecurringPaymentJson> {
        this.logger.log(`Update recurring payment [id=${id}]`);
        return runPosting(async (tx) => {
            await this.lock(tx, [id]);
            await this.assertReferencesExist(tx, input);
            return this.json(tx, await tx.recurringPayment.update({ where: { id }, data: input }));
        });
    }

    async setActive(id: number, active: boolean, today: string): Promise<RecurringPaymentJson> {
        this.logger.log(`${active ? "Resume" : "Pause"} recurring payment [id=${id}]`);
        return runPosting(async (tx) => {
            const stored = (await this.lock(tx, [id])).get(id)!;
            // Resuming one that is already active must not drop its missed months.
            if (stored.active === active) return this.json(tx, stored);
            const startMonth = active
                ? startMonthOnResume(stored.startMonth, today)
                : stored.startMonth;
            return this.json(
                tx,
                await tx.recurringPayment.update({ where: { id }, data: { active, startMonth } }),
            );
        });
    }

    /** Its months go with it; the transactions it created stay. */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete recurring payment [id=${id}]`);
        await runPosting(async (tx) => {
            await this.lock(tx, [id]);
            await tx.recurringPayment.delete({ where: { id } });
        });
    }

    /** Every due month of every active payment, oldest charge date first. */
    async getDue(today: string): Promise<DuePaymentJson[]> {
        this.logger.log(`Get due recurring payments on [${today}]`);
        const payments = await this.prisma.recurringPayment.findMany({
            where: { active: true },
            include: { occurrences: { select: { month: true } }, payAccount: true },
        });
        return payments
            .flatMap((payment) =>
                dueMonths(payment, new Set(payment.occurrences.map((o) => o.month)), today).map(
                    (month) => ({
                        recurringPaymentId: payment.id,
                        month,
                        date: chargeDay(month, payment.dayOfMonth),
                        name: payment.name,
                        amount: Money.serialize(payment.amount),
                        payAccountId: payment.payAccountId,
                        accountName: payment.payAccount.name,
                        accountActive: payment.payAccount.active,
                        revision: revisionOf(payment),
                    }),
                ),
            )
            .sort(
                (a, b) =>
                    a.date.localeCompare(b.date) ||
                    a.name.localeCompare(b.name) ||
                    a.recurringPaymentId - b.recurringPaymentId,
            );
    }

    /**
     * Creates a draft for each chosen month, all or none. The payments' row locks make a second
     * request for the same month wait and then see it recorded; the unique key on
     * (payment, month) backs that up. Drafts change no balance.
     *
     * Repeating a request with its key waits on the same locks, so any answer about the months
     * means the first attempt has finished: its drafts are returned if it stored them, and
     * otherwise this attempt decides. If one of its drafts was deleted since, the repeat is
     * refused: it neither creates that draft again nor returns one added later (R1-23-F8).
     */
    async addDrafts(
        selections: DueSelection[],
        today: string,
        key: string,
    ): Promise<{ transactions: TransactionJson[]; replayed: boolean }> {
        this.logger.log(`Add ${selections.length} recurring payments as drafts`);
        const request = keyedRequest(key, "ADD_RECURRING", {
            today,
            payments: selections.map((s) => ({ ...s, amount: s.amount.toFixed(2) })),
        });
        let outcome: { ids: number[]; replayed: boolean };
        try {
            outcome = await this.addOnce(selections, today, request);
        } catch (error) {
            if (!(error instanceof IdempotencyRace)) throw error;
            // Another request took the key meanwhile; rejects unless it was this same one.
            const ids = await findBatchReplay(this.prisma, request);
            if (ids === null) throw error;
            outcome = { ids, replayed: true };
        }
        try {
            const transactions = await Promise.all(
                outcome.ids.map((id) => this.transactionService.getById(id)),
            );
            return { transactions, replayed: outcome.replayed };
        } catch (error) {
            ConflictError.throwIf(
                error instanceof NotFoundError,
                "These recurring payments were already added, but at least one of their drafts " +
                    "was deleted since, so nothing was added again. A deleted month is due " +
                    "again and can be added from the due list.",
                DRAFTS_DELETED,
            );
            throw error;
        }
    }

    private addOnce(selections: DueSelection[], today: string, request: IdempotentRequest) {
        return runPosting(async (tx) => {
            const wanted = selections.map((s) => s.recurringPaymentId);
            const payments = await this.lockRows(tx, wanted);
            const replay = await findBatchReplay(tx, request);
            if (replay) return { ids: replay, replayed: true };
            // Only now: deleting a payment keeps its drafts, so a repeat must still find them.
            this.assertAllFound(wanted, payments);
            const accounts = new Map(
                (
                    await tx.account.findMany({
                        where: { id: { in: [...payments.values()].map((p) => p.payAccountId) } },
                    })
                ).map((account) => [account.id, account]),
            );
            const created: number[] = [];
            for (const { recurringPaymentId, month, amount, revision } of selections) {
                const payment = payments.get(recurringPaymentId)!;
                await this.assertOpen(tx, payment, month, today);
                // Read under the payment's row lock, so it can't change before the draft is made.
                ConflictError.throwIf(
                    revision !== revisionOf(payment),
                    `${payment.name} was changed after it was listed, so nothing was added. ` +
                        "Check it under Recurring payments, then add it again.",
                    PAYMENT_CHANGED,
                );
                const account = accounts.get(payment.payAccountId)!;
                ConflictError.throwIf(
                    !account.active,
                    `${payment.name} can't be added: the account ${account.name} is inactive`,
                    ACCOUNT_INACTIVE,
                );
                const transactionId = await this.transactionService.createDraftIn(
                    tx,
                    draftFor(payment, month, amount),
                );
                await this.record(tx, payment, { month, status: ADDED, transactionId });
                created.push(transactionId);
            }
            await recordBatchIdempotency(tx, request, created);
            return { ids: created, replayed: false };
        });
    }

    async skip(id: number, month: string, today: string): Promise<void> {
        this.logger.log(`Skip month [${month}] of recurring payment [id=${id}]`);
        await runPosting(async (tx) => {
            const payment = (await this.lock(tx, [id])).get(id)!;
            await this.assertOpen(tx, payment, month, today);
            await this.record(tx, payment, { month, status: SKIPPED, transactionId: null });
        });
    }

    /** Only a skip can be undone; an added month comes back by deleting its draft. */
    async undoSkip(id: number, month: string): Promise<void> {
        this.logger.log(`Undo skip of month [${month}] of recurring payment [id=${id}]`);
        const { count } = await this.prisma.recurringPaymentOccurrence.deleteMany({
            where: { recurringPaymentId: id, month, status: SKIPPED },
        });
        NotFoundError.throwIf(count === 0, `${month} is not skipped for this payment`);
    }

    /** Locks the payments in id order and returns them; 404 if one doesn't exist. */
    private async lock(tx: DbClient, wanted: number[]): Promise<Map<number, RecurringPayment>> {
        const payments = await this.lockRows(tx, wanted);
        this.assertAllFound(wanted, payments);
        return payments;
    }

    private async lockRows(tx: DbClient, wanted: number[]): Promise<Map<number, RecurringPayment>> {
        const ids = [...new Set(wanted)].sort((a, b) => a - b);
        await tx.$queryRaw`
            SELECT id FROM RecurringPayment WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
        `;
        const rows = await tx.recurringPayment.findMany({ where: { id: { in: ids } } });
        return new Map(rows.map((row) => [row.id, row]));
    }

    private assertAllFound(wanted: number[], payments: Map<number, RecurringPayment>): void {
        const missing = [...new Set(wanted)].filter((id) => !payments.has(id));
        NotFoundError.throwIf(
            missing.length > 0,
            `Recurring payment with [id:${missing.join(", ")}] not found`,
        );
    }

    /** The month is still due: not recorded, and allowed by the schedule. */
    private async assertOpen(
        tx: DbClient,
        payment: RecurringPayment,
        month: string,
        today: string,
    ): Promise<void> {
        const recorded = await tx.recurringPaymentOccurrence.findUnique({
            where: { recurringPaymentId_month: { recurringPaymentId: payment.id, month } },
        });
        ConflictError.throwIf(
            recorded !== null,
            `${payment.name} for ${month} was already ${recorded?.status === ADDED ? "added" : "skipped"}`,
            MONTH_RECORDED,
        );
        ConflictError.throwIf(
            !isDue(payment, month, today),
            `${payment.name} is not due for ${month}`,
            NOT_DUE,
        );
    }

    private async record(
        tx: DbClient,
        payment: RecurringPayment,
        occurrence: { month: string; status: string; transactionId: number | null },
    ): Promise<void> {
        try {
            await tx.recurringPaymentOccurrence.create({
                data: { recurringPaymentId: payment.id, ...occurrence },
            });
        } catch (error) {
            ConflictError.throwIf(
                (error as { code?: string }).code === "P2002",
                `${payment.name} for ${occurrence.month} was already recorded`,
                MONTH_RECORDED,
            );
            throw error;
        }
    }

    private async assertReferencesExist(tx: DbClient, input: RecurringPaymentInput): Promise<void> {
        const { payAccountId, storeId, personId, categoryId } = input;
        const account = await tx.account.findUnique({ where: { id: payAccountId } });
        BadRequestError.throwIf(!account, "The pay account doesn't exist", "payAccountId");
        BadRequestError.throwIf(
            storeId !== null && !(await tx.store.findUnique({ where: { id: storeId } })),
            "The store doesn't exist",
            "storeId",
        );
        BadRequestError.throwIf(
            personId !== null && !(await tx.person.findUnique({ where: { id: personId } })),
            "The person doesn't exist",
            "personId",
        );
        BadRequestError.throwIf(
            categoryId !== null && !(await tx.category.findUnique({ where: { id: categoryId } })),
            "The category doesn't exist",
            "categoryId",
        );
    }

    private async json(tx: DbClient, payment: RecurringPayment): Promise<RecurringPaymentJson> {
        const skipped = await tx.recurringPaymentOccurrence.findMany({
            where: {
                recurringPaymentId: payment.id,
                status: SKIPPED,
                month: { gte: payment.startMonth },
            },
            orderBy: { month: "asc" },
        });
        return toRecurringPaymentJson(
            payment,
            skipped.map((o) => o.month),
        );
    }
}
