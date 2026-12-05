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
 * Types a new transaction can start as, Expense (the default) first. Refunds start from a
 * processed expense, and starting balances from account setup, as in the classic dialog
 * (R1-16 revisits both).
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
