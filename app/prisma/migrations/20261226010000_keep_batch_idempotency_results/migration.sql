-- AlterTable
ALTER TABLE `IdempotencyRecord` ADD COLUMN `transactionIds` JSON NULL,
    MODIFY `transactionId` INTEGER NULL;
