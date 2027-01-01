import { Account } from "@prisma/client";
import { BaseService, DbClient } from "../utilities/BaseService";
import { AccountJson } from "./AccountJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { lockForPosting, runPosting } from "../transaction/PostingLocks";
import { TransactionTypeEnum } from "../transaction/TransactionType";

export class AccountService extends BaseService {
    constructor() {
        super(AccountService.name);
    }

    async get(): Promise<AccountJson[]> {
        this.logger.log(`Get all accounts`);
        return (await this.prisma.account.findMany()).map(AccountJson.from);
    }

    async getById(id: number): Promise<AccountJson> {
        this.logger.log(`Get account by [id:${id}]`);

        const data = await this.prisma.account.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Account with [id:${id}] not found`);

        return AccountJson.from(data);
    }

    async create(account: AccountJson): Promise<AccountJson> {
        this.logger.log(`Create new account`, account);

        return AccountJson.from(
            await this.prisma.account.create({
                data: {
                    name: account.getName(),
                    accountType: account.getAccountType(),
                    currency: account.getCurrency(),
                    active: account.isActive(),
                },
            }),
        );
    }

    async update(id: number, account: AccountJson): Promise<AccountJson> {
        this.logger.log(`Update account with [id=${id}]`);

        BadRequestError.throwIf(id != account.getId(), `Account id mismatch`);

        const existingAccount = await this.getById(id);

        this.logger.log(`Update existing account`, existingAccount);
        this.logger.log(`Account updated data`, account);

        return AccountJson.from(
            await this.prisma.account.update({
                where: { id },
                data: {
                    name: account.getName(),
                    accountType: account.getAccountType(),
                    currency: account.getCurrency(),
                    active: account.isActive(),
                },
            }),
        );
    }

    /**
     * Deactivates an account that can't be deleted; nothing else about it changes. Refused like
     * the delete when a recurring payment uses it: one may have been added since that answer.
     */
    async deactivate(id: number): Promise<AccountJson> {
        this.logger.log(`Deactivate account with [id=${id}]`);

        return runPosting(async (tx) => {
            await this.lockWithoutRecurringPayments(tx, id);
            return AccountJson.from(
                await tx.account.update({ where: { id }, data: { active: false } }),
            );
        });
    }

    /**
     * Deletes an account that was never used, together with the starting balance it got when it
     * was created: all or nothing. That is the one processed transaction that can be deleted, as
     * nothing was ever posted on top of it. An account with any other transaction stays. The
     * recurring payments come first: the dialog deactivates an account refused as in use.
     */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete account with [id=${id}]`);

        await runPosting(async (tx) => {
            const account = await this.lockWithoutRecurringPayments(tx, id);

            const transactions = await tx.transaction.findMany({
                where: { OR: [{ payAccountId: id }, { counterpartyAccountId: id }] },
                select: { id: true, type: true },
            });
            ConflictError.throwIf(
                transactions.some((t) => t.type !== TransactionTypeEnum.INIT_BALANCE),
                `${account.name} has transactions, so it can't be deleted. Deactivate it instead.`,
                "ACCOUNT_IN_USE",
            );

            const transactionId = { in: transactions.map((t) => t.id) };
            await tx.balance.deleteMany({ where: { accountId: id } });
            await tx.transactionItem.deleteMany({ where: { transactionId } });
            await tx.transaction.deleteMany({ where: { id: transactionId } });
            await tx.account.delete({ where: { id } });
        });
    }

    /**
     * Locks the account's row and returns it, unless a recurring payment uses it. Postings and
     * recurring payments lock that row too: one under way is waited for and then seen.
     */
    private async lockWithoutRecurringPayments(tx: DbClient, id: number): Promise<Account> {
        await lockForPosting(tx, { accountIds: [id] });
        const account = await tx.account.findUnique({ where: { id } });
        NotFoundError.throwIf(!account, `Account with [id:${id}] not found`);
        ConflictError.throwIf(
            (await tx.recurringPayment.count({ where: { payAccountId: id } })) > 0,
            `${account!.name} is used by a recurring payment, so it can't be deleted. ` +
                "Delete that payment or change its account first.",
            "ACCOUNT_HAS_RECURRING_PAYMENTS",
        );
        return account!;
    }
}
