import { BaseService } from "../utilities/BaseService";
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
     * Deletes an account that was never used, together with the starting balance it got when it
     * was created: all or nothing. That is the one processed transaction that can be deleted, as
     * nothing was ever posted on top of it. An account with any other transaction stays.
     */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete account with [id=${id}]`);

        await runPosting(async (tx) => {
            // Postings lock the account's row too, so none can slip in between.
            await lockForPosting(tx, { accountIds: [id] });
            const account = await tx.account.findUnique({ where: { id } });
            NotFoundError.throwIf(!account, `Account with [id:${id}] not found`);

            const transactions = await tx.transaction.findMany({
                where: { OR: [{ payAccountId: id }, { counterpartyAccountId: id }] },
                select: { id: true, type: true },
            });
            ConflictError.throwIf(
                transactions.some((t) => t.type !== TransactionTypeEnum.INIT_BALANCE),
                `${account!.name} has transactions, so it can't be deleted. Deactivate it instead.`,
                "ACCOUNT_IN_USE",
            );
            ConflictError.throwIf(
                (await tx.recurringPayment.count({ where: { payAccountId: id } })) > 0,
                `${account!.name} is used by a recurring payment, so it can't be deleted. ` +
                    "Delete that payment or change its account first.",
                "ACCOUNT_HAS_RECURRING_PAYMENTS",
            );

            const transactionId = { in: transactions.map((t) => t.id) };
            await tx.balance.deleteMany({ where: { accountId: id } });
            await tx.transactionItem.deleteMany({ where: { transactionId } });
            await tx.transaction.deleteMany({ where: { id: transactionId } });
            await tx.account.delete({ where: { id } });
        });
    }
}
