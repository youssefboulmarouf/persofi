-- CreateTable
CREATE TABLE `RecurringPayment` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(80) NOT NULL,
    `amount` DECIMAL(10, 2) NOT NULL,
    `dayOfMonth` INTEGER NOT NULL,
    `startMonth` CHAR(7) NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `notes` VARCHAR(100) NULL,
    `payAccountId` INTEGER NOT NULL,
    `storeId` INTEGER NULL,
    `personId` INTEGER NULL,
    `categoryId` INTEGER NULL,

    INDEX `RecurringPayment_payAccountId_idx`(`payAccountId`),
    INDEX `RecurringPayment_storeId_idx`(`storeId`),
    INDEX `RecurringPayment_personId_idx`(`personId`),
    INDEX `RecurringPayment_categoryId_idx`(`categoryId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RecurringPaymentOccurrence` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `month` CHAR(7) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `recurringPaymentId` INTEGER NOT NULL,
    `transactionId` INTEGER NULL,

    UNIQUE INDEX `RecurringPaymentOccurrence_transactionId_key`(`transactionId`),
    UNIQUE INDEX `RecurringPaymentOccurrence_recurringPaymentId_month_key`(`recurringPaymentId`, `month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `RecurringPayment` ADD CONSTRAINT `RecurringPayment_payAccountId_fkey` FOREIGN KEY (`payAccountId`) REFERENCES `Account`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecurringPayment` ADD CONSTRAINT `RecurringPayment_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecurringPayment` ADD CONSTRAINT `RecurringPayment_personId_fkey` FOREIGN KEY (`personId`) REFERENCES `Person`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecurringPayment` ADD CONSTRAINT `RecurringPayment_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `Category`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecurringPaymentOccurrence` ADD CONSTRAINT `RecurringPaymentOccurrence_recurringPaymentId_fkey` FOREIGN KEY (`recurringPaymentId`) REFERENCES `RecurringPayment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecurringPaymentOccurrence` ADD CONSTRAINT `RecurringPaymentOccurrence_transactionId_fkey` FOREIGN KEY (`transactionId`) REFERENCES `Transaction`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

