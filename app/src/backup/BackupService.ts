import { Prisma } from "@prisma/client";
import { BaseService } from "../utilities/BaseService";
import AppError from "../utilities/errors/AppError";

export interface BackupData {
    exportedAt: string;
    version: number;
    accounts: any[];
    balances: any[];
    stores: any[];
    persons: any[];
    brands: any[];
    categories: any[];
    products: any[];
    variants: any[];
    productVariantBrands: any[];
    transactions: any[];
    transactionItems: any[];
    /** Absent from backups made before R1-23; they restore with none. */
    recurringPayments?: any[];
    recurringPaymentOccurrences?: any[];
}

const REQUIRED_COLLECTIONS = [
    "accounts",
    "balances",
    "stores",
    "persons",
    "brands",
    "categories",
    "products",
    "variants",
    "productVariantBrands",
    "transactions",
    "transactionItems",
] as const satisfies readonly (keyof BackupData)[];

const RECURRING_COLLECTIONS = [
    "recurringPayments",
    "recurringPaymentOccurrences",
] as const satisfies readonly (keyof BackupData)[];

/**
 * Refuses a file that isn't a whole backup, before anything is deleted: a restore replaces all
 * data, so a missing list would empty its table. Every backup ever exported has the required
 * lists, empty or not. The recurring ones came with R1-23: a file has both or neither.
 */
function assertCompleteBackup(data: unknown): asserts data is BackupData {
    const backup = (data ?? {}) as Record<string, unknown>;
    if (backup.version !== 1) {
        throw invalidBackup("This isn't a Persofi backup, or its version isn't supported.");
    }
    const hasRecurring = RECURRING_COLLECTIONS.some((name) => backup[name] !== undefined);
    const expected = [...REQUIRED_COLLECTIONS, ...(hasRecurring ? RECURRING_COLLECTIONS : [])];
    const broken = expected.filter((name) => !Array.isArray(backup[name]));
    if (broken.length > 0) {
        throw invalidBackup(
            `This backup file is incomplete or damaged (missing or invalid: ${broken.join(", ")}).`,
        );
    }
}

const invalidBackup = (reason: string) =>
    new AppError(
        "BadRequestError",
        400,
        `${reason} Nothing was changed.`,
        undefined,
        "INVALID_BACKUP",
    );

/** How long a restore may wait to start, and run, before Prisma rolls it back. */
const RESTORE_MAX_WAIT_MS = 10_000;
const RESTORE_TIMEOUT_MS = 5 * 60_000;

export class BackupService extends BaseService {
    constructor() {
        super(BackupService.name);
    }

    async exportAll(): Promise<BackupData> {
        this.logger.log("Exporting full database backup");

        const [
            accounts,
            balances,
            stores,
            persons,
            brands,
            categories,
            products,
            variants,
            productVariantBrands,
            transactions,
            transactionItems,
            recurringPayments,
            recurringPaymentOccurrences,
        ] = await Promise.all([
            this.prisma.account.findMany(),
            this.prisma.balance.findMany(),
            this.prisma.store.findMany(),
            this.prisma.person.findMany(),
            this.prisma.brand.findMany(),
            this.prisma.category.findMany(),
            this.prisma.product.findMany(),
            this.prisma.productVariant.findMany(),
            this.prisma.productVariantBrand.findMany(),
            this.prisma.transaction.findMany({ include: { items: false } }),
            this.prisma.transactionItem.findMany(),
            this.prisma.recurringPayment.findMany(),
            this.prisma.recurringPaymentOccurrence.findMany(),
        ]);

        return {
            exportedAt: new Date().toISOString(),
            version: 1,
            accounts,
            balances,
            stores,
            persons,
            brands,
            categories,
            products,
            variants,
            productVariantBrands,
            transactions,
            transactionItems,
            recurringPayments,
            recurringPaymentOccurrences,
        };
    }

    async importAll(data: unknown): Promise<void> {
        assertCompleteBackup(data);

        this.logger.log("Starting full database restore");

        // One database transaction: if any insert fails, the deletes roll back with it and the
        // current data stays as it was. InnoDB rolls back deleteMany like any other row change.
        try {
            await this.prisma.$transaction(
                async (tx) => {
                    this.logger.log("Deleting existing data");

                    // Delete in child-first order (FK constraints). Idempotency records are operational data,
                    // not part of the backup: they point at transaction ids that the restore replaces.
                    await tx.idempotencyRecord.deleteMany();
                    await tx.recurringPaymentOccurrence.deleteMany();
                    await tx.recurringPayment.deleteMany();
                    await tx.transactionItem.deleteMany();
                    await tx.balance.deleteMany();
                    await tx.transaction.deleteMany();
                    await tx.productVariantBrand.deleteMany();
                    await tx.productVariant.deleteMany();
                    await tx.product.deleteMany();
                    await tx.account.deleteMany();
                    await tx.store.deleteMany();
                    await tx.person.deleteMany();
                    await tx.brand.deleteMany();
                    await tx.category.deleteMany();

                    this.logger.log("Inserting backup data");

                    // Insert in parent-first order
                    if (data.categories.length)
                        await tx.category.createMany({ data: data.categories });
                    if (data.brands.length) await tx.brand.createMany({ data: data.brands });
                    if (data.persons.length) await tx.person.createMany({ data: data.persons });
                    if (data.stores.length) await tx.store.createMany({ data: data.stores });
                    if (data.accounts.length) await tx.account.createMany({ data: data.accounts });
                    if (data.products.length) await tx.product.createMany({ data: data.products });
                    if (data.variants.length)
                        await tx.productVariant.createMany({ data: data.variants });
                    if (data.productVariantBrands.length)
                        await tx.productVariantBrand.createMany({
                            data: data.productVariantBrands,
                        });
                    if (data.transactions.length)
                        await tx.transaction.createMany({ data: data.transactions });
                    if (data.transactionItems.length)
                        await tx.transactionItem.createMany({ data: data.transactionItems });
                    if (data.balances.length) await tx.balance.createMany({ data: data.balances });

                    if (data.recurringPayments?.length)
                        await tx.recurringPayment.createMany({ data: data.recurringPayments });
                    if (data.recurringPaymentOccurrences?.length)
                        await tx.recurringPaymentOccurrence.createMany({
                            data: data.recurringPaymentOccurrences,
                        });
                },
                { maxWait: RESTORE_MAX_WAIT_MS, timeout: RESTORE_TIMEOUT_MS },
            );
        } catch (e) {
            if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2028") {
                // Interactive transaction expired or couldn't start; Prisma rolled it back.
                this.logger.error("Restore timed out and was rolled back", e);
                throw new AppError(
                    "RestoreTimeoutError",
                    503,
                    "The restore took too long and was cancelled. Nothing was changed.",
                    undefined,
                    "RESTORE_TIMEOUT",
                );
            }
            if (
                e instanceof Prisma.PrismaClientKnownRequestError ||
                e instanceof Prisma.PrismaClientValidationError
            ) {
                // The file's rows don't fit the database (a missing reference, a duplicate id, an
                // unknown field). Nothing was changed; say so without the stack of Prisma detail.
                this.logger.error("Restore rolled back", e);
                throw invalidBackup(
                    "This backup file doesn't match the database, so it wasn't restored.",
                );
            }
            throw e;
        }

        this.logger.log("Restore complete");
    }
}
