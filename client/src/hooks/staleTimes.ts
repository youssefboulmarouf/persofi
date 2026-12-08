// How long fetched data counts as fresh before a remount or window focus refetches it (R1-19).
// Writes made in this app update or invalidate their own caches, so these only bound how long
// a change made elsewhere (another tab, a restore) can go unseen.

/** Transactions, a transaction, its refundable amount. */
export const TRANSACTIONS_STALE_MS = 30 * 1000;
/** Accounts, stores, persons, categories, products, brands: they change rarely. */
export const REFERENCE_STALE_MS = 5 * 60 * 1000;
