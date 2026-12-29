export enum ModalTypeEnum {
    ADD = "Add",
    UPDATE = "Update",
    DELETE = "Delete",
}

export enum CurrencyEnum {
    CAD = "CAD",
    MAD = "MAD",
    USD = "USD",
}

export enum AccountTypeEnum {
    DEBIT = "Debit",
    CREDIT = "Credit",
    CASH = "Cash",
    SAVING = "Saving",
}

export enum TransactionTypeEnum {
    EXPENSE = "Expense",
    INCOME = "Income",
    CREDIT_PAYMENT = "Credit_Payment",
    REFUND = "Refund",
    TRANSFER = "Transfer",
    INIT_BALANCE = "Init_Balance",
}

export enum UintTypeEnum {
    L = "L",
    ML = "mL",
    KG = "Kg",
    G = "g",
    PIECE = "Piece",
    PACK = "Pack",
}

export type AccountJson = {
    id: number;
    name: string;
    accountType: AccountTypeEnum;
    currency: CurrencyEnum;
    active: boolean;
};

export type BalanceJson = {
    id: number;
    amount: number;
    date: Date;
    accountId: number;
    transactionId: number;
};

export type StoreJson = {
    id: number;
    name: string;
    url: string;
    active: boolean;
};

export type BrandJson = {
    id: number;
    name: string;
    url: string;
    active: boolean;
};

export type PersonJson = {
    id: number;
    name: string;
    active: boolean;
};

export type CategoryJson = {
    id: number;
    name: string;
    active: boolean;
    parentCategoryId: number | null;
};

export type ProductJson = {
    id: number;
    name: string;
    active: boolean;
    categoryId: number;
    variants: ProductVariantJson[];
};

export type ProductVariantJson = {
    id: number;
    productId: number;
    unitSize: number;
    unitType: UintTypeEnum;
    description: string;
    active: boolean;
};

/** A variant to save. Its size is the text typed: a number could drop digits before the check. */
export type ProductVariantInput = Omit<ProductVariantJson, "unitSize"> & { unitSize: string };

export type TransactionJson = {
    id: number;
    date: Date;
    type: TransactionTypeEnum;
    notes: string;
    processed: boolean;
    items: TransactionItemJson[];
    payAccountId: number | null;
    counterpartyAccountId: number | null;
    storeId: number | null;
    personId: number | null;
    refundOfId: number | null;
    subtotal: number;
    taxTotal: number;
    grandTotal: number;
    amount: number;
};

export type TransactionItemJson = {
    id: number;
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    transactionId: number;
    variantId: number | null;
    categoryId: number | null;
    brandId: number | null;
};

/** A monthly expense, e.g. a membership (R1-23). Months are YYYY-MM. */
export type RecurringPaymentJson = {
    id: number;
    name: string;
    amount: number;
    dayOfMonth: number;
    startMonth: string;
    active: boolean;
    payAccountId: number;
    storeId: number | null;
    personId: number | null;
    categoryId: number | null;
    notes: string | null;
    skippedMonths: string[];
};

/** One month of a recurring payment that is neither added nor skipped. */
export type DuePaymentJson = {
    recurringPaymentId: number;
    month: string;
    /** The charge date, YYYY-MM-DD. */
    date: string;
    name: string;
    amount: number;
    payAccountId: number;
    accountName: string;
    accountActive: boolean;
    /** Identifies the settings listed; sent back when adding. */
    revision: string;
};
