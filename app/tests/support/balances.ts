import { Balance, PrismaClient } from "@prisma/client";

/**
 * The account's latest balance by the application's own rule: highest id, i.e. posting order
 * (POSTING_MATRIX.md §7). Ordering by date is not enough: a starting balance and a posting made
 * in the same millisecond tie, and MySQL may then return either first.
 */
export function latestBalance(prisma: PrismaClient, accountId: number): Promise<Balance> {
    return prisma.balance.findFirstOrThrow({ where: { accountId }, orderBy: { id: "desc" } });
}

/**
 * Deletes accounts with everything that points at them. Balances go first, for every
 * transaction that touches any of the accounts: a transfer left behind by a failed assertion
 * also has a balance row on the other account, which would block deleting it.
 */
export async function deleteAccounts(prisma: PrismaClient, ...ids: number[]): Promise<void> {
    const owned = { OR: [{ payAccountId: { in: ids } }, { counterpartyAccountId: { in: ids } }] };
    await prisma.balance.deleteMany({
        where: { OR: [{ accountId: { in: ids } }, { transaction: owned }] },
    });
    await prisma.transactionItem.deleteMany({ where: { transaction: owned } });
    await prisma.transaction.deleteMany({ where: owned });
    await prisma.account.deleteMany({ where: { id: { in: ids } } });
}
