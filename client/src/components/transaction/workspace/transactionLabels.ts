import { TransactionTypeEnum } from "../../../model/PersofiModels";

export const TRANSACTION_TYPE_LABELS: Record<TransactionTypeEnum, string> = {
    [TransactionTypeEnum.EXPENSE]: "Expense",
    [TransactionTypeEnum.INCOME]: "Income",
    [TransactionTypeEnum.TRANSFER]: "Transfer",
    [TransactionTypeEnum.CREDIT_PAYMENT]: "Credit payment",
    [TransactionTypeEnum.REFUND]: "Refund",
    [TransactionTypeEnum.INIT_BALANCE]: "Starting balance",
};

/**
 * Types the selector offers for a new transaction, Expense (the default) first. A refund
 * starts from a processed expense (its Refund button), and a starting balance stays in
 * account setup, where an account gets it when created (R1-16 decision).
 */
export const NEW_TRANSACTION_TYPES = [
    TransactionTypeEnum.EXPENSE,
    TransactionTypeEnum.INCOME,
    TransactionTypeEnum.TRANSFER,
    TransactionTypeEnum.CREDIT_PAYMENT,
] as const;

export type NewTransactionType = (typeof NEW_TRANSACTION_TYPES)[number];

/** The type named in `?type=`, if a new transaction may start as it; otherwise Expense. */
export function newTypeFrom(value: string | null): NewTransactionType {
    return (NEW_TRANSACTION_TYPES as readonly string[]).includes(value ?? "")
        ? (value as NewTransactionType)
        : TransactionTypeEnum.EXPENSE;
}
