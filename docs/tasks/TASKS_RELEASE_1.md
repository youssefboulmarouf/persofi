# Release 1 Tasks — Trustworthy Manual Entry

> Created: 2026-09-28
> Covers: R1A Financial Guardrails (Execution Plan steps 1–4) and R1B Manual Entry Rescue (steps 5–9).
> Source of truth for scope and acceptance: [EXECUTION_PLAN.md](../EXECUTION_PLAN.md) and [ROADMAP.md](../ROADMAP.md). This file breaks that scope into implementable tasks.

## How to Use

- Work top to bottom unless a task says it can run in parallel.
- Before every task, run the M0 gates: `scripts/run-backend-tests.sh`, plus `lint`, `typecheck` and `format:check` in `app/` and `client/`.
- Schema changes use a new additive Prisma migration. Take a JSON backup (Settings → Export) before applying one to retained data.
- Tick the checkbox when all of the task's acceptance criteria pass. Record decisions in the task itself.

Size: S ≈ under half a day, M ≈ 1–2 days, L ≈ 3+ days.

## Known Defects in the Current Code

These were found while writing the tasks. Each one is assigned to a task below.

| # | Defect | Location | Task |
|---|---|---|---|
| D1 | Money is parsed with `Number()` and compared with `!==`, so a valid expense like `0.1 + 0.2 = 0.3` fails validation | `TransactionJson.from`, `BalanceJson.from`, `TransactionValidator.mustEq` | R1-02 |
| D2 | Processing is not atomic: balance rows are written one by one and `processed` is set last. A failure halfway (e.g. the second leg of a transfer) leaves partial balances and an unprocessed transaction that can be processed again | `TransactionService.processTransaction` | R1-06 |
| D3 | Two concurrent process requests both pass the `isProcessed()` check and apply the balances twice | `TransactionService.processTransaction` | R1-06 |
| D4 | `update` checks `processed` on the request body, not the database, so a client can edit a processed transaction by sending `processed: false` | `TransactionService.update` | R1-05 |
| D5 | `update` deletes items, updates the transaction and inserts items as three separate writes; a failure can leave a transaction with no items | `TransactionService.update` | R1-05 |
| D6 | The latest balance is chosen by transaction date only. Processing a back-dated transaction writes a row older than the current latest, so its effect is silently lost from the next calculation. Ties on the same date are non-deterministic | `BalanceService.getLatestBalanceOfAccount` | R1-04 |
| D7 | Refunds are not checked against the original: `refundOfId` may point to any transaction, and the total refunded is unlimited | `TransactionValidator.validateRefund`, processor | R1-08 |
| D9 | `GET /api/transactions` has no ordering | `TransactionService.get` | R1-18 |
| D10 | `INIT_BALANCE` detects "no balance yet" by matching an error message string | `processInitBalanceTransaction` | R1-03 |
| D11 | Two *different* transactions processed at the same time on the same account both read the same latest balance and each append a new row from it, so one effect is lost. Two refunds of the same expense processed at the same time can both pass the remaining-amount check | `BalanceService`, processor | R1-06, R1-08 |

---

## Phase 1 — Financial Guardrails (R1A)

Goal: create, update and process are deterministic, atomic, retry-safe and covered by tests. Phase 2 cannot ship Save & Process until this phase passes its gate.

### [x] R1-01 — Specify the Posting Matrix (S)

Plan: Step 1 / FIN-001. Depends on: nothing.

Write `docs/POSTING_MATRIX.md` and get it approved before changing any processing code.

- For each type (Expense, Income, Transfer, Credit_Payment, Refund, Init_Balance), list the required and forbidden fields, the allowed account types for pay and counterparty, and the signed effect on each account.
- Credit representation: record the current convention (a credit balance is positive debt; an expense increases it and a payment reduces it) and confirm it.
- Which field holds the amount: Expense and Refund use `grandTotal`; the others use `amount`. Confirm this or unify it.
- Refund rules: the original must be a processed Expense. Decide which accounts a refund may credit (the original pay account only, or any account). Define "remaining refundable" (grand total minus processed refunds; decide whether draft refunds count).
- Currency is out of scope for Release 1. Treat all account amounts as the same currency/unit; do not add currency checks or conversions. Multi-currency support is deferred.
- Init_Balance: at most one per account, and it must be the account's first balance. Decide whether zero or negative starting balances are allowed (the validator currently rejects them, but a credit card can start at 0).
- Back-dating policy for D6: decide whether processing a transaction dated before the account's latest balance is (a) rejected, or (b) allowed, with the new row inserted in order and later rows recomputed. Recommendation: (a) for Release 1, because (b) belongs to F5.

Acceptance:
- The matrix covers every type × account-type combination, including rejected ones.
- The open decisions above are resolved and written down.

### [x] R1-02 — Decimal-Safe Money Type (M)

Plan: Step 2 / FIN-002. Depends on: R1-01. Fixes: D1.

- Add a money utility in `app/src/utilities/` built on `Prisma.Decimal`: parse, add, subtract, compare, round to 2 dp, and serialize.
- Use it for all **backend financial calculations**: validator comparisons, balance effects (R1-03), allocation (R1-03), latest-balance arithmetic, and remaining-refundable (R1-08).
- Replace `mustEq`, `mustGt0` and the other comparisons in `TransactionValidator` with decimal comparisons.
- Reject money inputs with more than 2 decimal places or values outside `Decimal(10,2)`.
- **API format is unchanged:** money fields are sent and received as JSON numbers with at most 2 decimals, as today. Parse them into `Decimal` at the boundary (`TransactionJson.from`, `BalanceJson.from`) and convert back to numbers only when serializing responses. No client type changes are part of this task.
- Out of scope: the client's own arithmetic. Client-side totals are display-only, and the backend is authoritative (see R1-13 and R1-15).

Acceptance:
- Unit tests pass for `0.1 + 0.2 = 0.3`, `19.99 + 1.50 = 21.49`, values near the column limit, and precision rejection.
- The validator, effect calculator, allocation, balance and refund code in `app/src` does no money arithmetic or comparison with JS `number`.
- Existing API tests pass with no change to the response shape.

### [x] R1-03 — Pure Balance-Effect Calculator (M)

Plan: Step 2 / FIN-002, DOM-007. Depends on: R1-01, R1-02. Fixes: D10.

- Add a pure function, e.g. `computeBalanceEffects(transaction, accountsById) → { accountId, delta }[]`, that implements the matrix exactly. It must not call Prisma.
- Move account-type and Init_Balance checks into it (or a sibling pure validator). Return typed errors instead of matching message strings.
- Change `TransactionProcessorService` to apply the computed deltas instead of doing arithmetic per type.
- Add a pure `computeAllocation(transaction)` that returns allocated, unallocated and the derived itemization status (`NOT_ITEMIZED | PARTIAL | NEEDS_REVIEW | COMPLETE`). Items never affect financial validity.

Acceptance:
- Table-driven unit tests cover every row of the matrix, including rejections.
- The existing processing integration tests pass unchanged.

### [x] R1-04 — Deterministic Latest Balance (S)

Plan: Step 2. Depends on: R1-01 (back-dating decision). Fixes: D6.

- Order the latest balance by `id desc` so same-day postings follow processing order.
- Apply the back-dating policy from R1-01. If it is "reject", processing fails with a clear 409 when the transaction calendar day is before the latest balance calendar day for any affected account.
- Add an integration test for back-dated processing and for two transactions on the same date.

### [x] R1-05 — Transaction-Scoped Services and Atomic Create/Update (M)

Plan: Step 3 / FIN-004. Depends on: R1-02. Fixes: D4, D5.

- Let services run inside a Prisma interactive transaction. For example, an optional `tx: Prisma.TransactionClient` parameter on `BaseService` methods, or a unit-of-work helper, while keeping the single shared client from `utilities/prisma.ts`.
- `create`: insert the transaction and its items in one database transaction. This is already a nested create, so confirm it and keep it that way.
- `update`: load the existing row from the database inside the transaction. Reject it if the stored row is processed (ignore `processed` in the body). Replace items and update fields in one `$transaction`.
- Check that IDs referenced by `refundOfId`, `storeId`, `personId`, the accounts, and the items' variant/brand/category exist, and return 400 rather than a raw FK error.

Acceptance:
- A PUT with `processed: false` on a processed transaction returns 400/409 and changes nothing.
- An injected failure during item insert leaves the original transaction and its items unchanged.

### [x] R1-06 — Atomic, Race-Safe Processing (M)

Plan: Step 3 / FIN-004, FIN-006. Depends on: R1-03, R1-04, R1-05. Fixes: D2, D3, D11 (balances).

- Put the whole of `processTransaction` in one interactive `$transaction`.
- Claim the transaction first with `updateMany({ where: { id, processed: false }, data: { processed: true } })`. If the count is 0, reject with "already processed" and write nothing.
- Read the latest balances, apply the R1-03 effects and write the balance rows inside the same transaction.
- Any thrown error rolls back the claim and all balance rows.

**Serialization strategy (decided): pessimistic row locks in a fixed order.** This is shared by every processing path (process, create-and-process, update-and-process, refunds).

- Add one helper, e.g. `lockForPosting(tx, { transactionId?, accountIds, refundOfId? })`. Nothing in the database transaction reads data before it, and every step is a locking read:
  1. For an existing transaction (process, update-and-process), lock and read its row: `SELECT ... FROM Transaction WHERE id = ? FOR UPDATE`. This gives the account IDs and `refundOfId`, and replaces the plain `getById` read. For create-and-process, the IDs come from the payload and this step is skipped.
  2. If the transaction is a refund, lock the original expense row: `SELECT id FROM Transaction WHERE id = ? FOR UPDATE`.
  3. Lock every affected account row, sorted by ascending ID: `SELECT id FROM Account WHERE id IN (...) ORDER BY id FOR UPDATE`. For update-and-process, use the union of the stored and new account IDs.
- Then run the claim (`updateMany ... processed: false`), the balance reads and the writes.
- Because the order is always "own transaction row, then original expense, then accounts by ascending ID", two postings can't deadlock each other on these locks.
- Use `tx.$queryRaw` for the locking selects, because Prisma has no `FOR UPDATE` API.
- MySQL runs at REPEATABLE READ, where the snapshot is fixed by the first plain read. Taking the locks first means the snapshot is created only after any competing posting has committed. Also read the latest balances and the refund sum with locking reads (`FOR UPDATE`) as defense in depth, so correctness doesn't depend on statement order alone.
- Rejected alternatives: SERIALIZABLE isolation (gap-lock deadlocks and retry logic for little gain), and optimistic version columns (a schema change and retry loop that F5 owns).
- If a lock wait times out or MySQL reports a deadlock, return 409 and write nothing. The client retries with the same idempotency key.

Acceptance:
- Integration test: a failure injected after the first leg of a transfer leaves no balance rows and `processed = false`.
- Integration test: N parallel `POST /:id/process` calls produce exactly one set of balance rows.
- Integration test: N parallel processes of *different* expenses on the same account leave a final balance equal to the start minus the sum of all of them.
- Integration test: parallel transfers A→B and B→A complete without deadlock errors and leave correct balances.

Implementation notes (2026-11-12, R1-09-A) — the strategy as built:
- Every posting runs in `runPosting` (`app/src/transaction/PostingLocks.ts`): **READ COMMITTED**, `innodb_lock_wait_timeout = 5` s, Prisma timeout 30 s. READ COMMITTED replaced the default REPEATABLE READ: plain reads see the latest committed data after a lock wait, and locking reads take no gap locks, which had let postings on *neighbouring* accounts deadlock.
- `lockForPosting` takes row locks in one order: the transaction's own row, then the refunded original, then all affected accounts in ascending id. Account rows are what serialize postings; the latest balance is also read `FOR UPDATE` as a second guard.
- Deadlocks (1213) and lock-wait timeouts (1205, P2034) roll back and return **409 `POSTING_CONFLICT`**; the client retries, with the same `Idempotency-Key` where it sent one.
- Limits: postings on one account are fully serial (fine for a single user). A posting that waits more than 5 s on a lock fails with 409 instead of queueing. Correctness rests on every posting path calling `lockForPosting` first; balance rows written outside it (the balance PUT/DELETE endpoints) are not protected. The refund sum is a plain read under the original's lock (see R1-08).
- Evidence: the same-account and A↔B transfer tests hold the first posting after it has its locks, wait for MySQL to report the second one's lock wait on `Account`, then release. With the account locks removed, both fail.

### [x] R1-07 — Save & Process Operations with Idempotency (L)

Plan: Step 3–4 / FIN-003, FIN-004. Depends on: R1-05, R1-06.

**Endpoints (decided):**

| Operation | Endpoint | Used by |
|---|---|---|
| Create draft | `POST /api/transactions` (existing) | Save Draft, new |
| Update draft | `PUT /api/transactions/:id` (existing) | Save Draft, existing draft |
| Process stored draft | `POST /api/transactions/:id/process` (existing, made atomic in R1-06) | List "Process" action |
| **Create and process** | `POST /api/transactions/process` | Save & Process, new |
| **Update and process** | `PUT /api/transactions/:id/process` | Save & Process, existing draft |

- **Create and process:** validate, insert the transaction and items, apply balance effects and set `processed = true` in one Prisma interactive transaction.
- **Update and process:** in one Prisma interactive transaction, load the stored row, reject it if processed, replace fields and items, claim it (`processed = false → true`, as in R1-06) and apply the balance effects. If processing fails, the draft keeps its previous stored contents; the edit is not half-saved.
- Both operations reuse the R1-05 update logic and the R1-06 processing logic inside the same `tx`. There are no separate code paths.

**Idempotency:**

- Add an additive migration for a new model:

      IdempotencyRecord {
        key           VARCHAR(64)  unique
        operation     VARCHAR(32)   // e.g. CREATE, UPDATE, CREATE_PROCESS, UPDATE_PROCESS
        requestHash   CHAR(64)      // SHA-256 of the canonical request
        transactionId Int
        createdAt     DateTime
      }

  A separate table (rather than a column on `Transaction`) is used because one transaction can receive several keyed operations: Save Draft, then Save & Process.
- Canonical request: the validated, normalized payload after decimal parsing (R1-02), with money as fixed 2-dp strings, keys sorted, items in submitted order, and the target `:id` and operation included. Hash it with SHA-256.
- The client sends an `Idempotency-Key` header on all four write operations. It is required on the two process operations and optional on draft create/update.
- Write the record in the **same** database transaction as the operation. Then:
  - New key: run the operation and store the record.
  - Same key and same hash: apply nothing and return 200 with the current state of the stored transaction.
  - Same key and different hash or operation: return 409 and apply nothing.
  - Concurrent same key: the unique constraint fails (`P2002`) on the loser. Re-read the record and respond as above.
- A failed operation rolls back its record, so the key is **not** consumed and the client can retry with a corrected payload.
- Records are kept for Release 1 with no cleanup. Pruning is R3 work if the table grows.
- `IdempotencyRecord` is operational data and is not included in backup/restore. Note this in OPERATIONS.md.

Acceptance:
- The same key sent twice to either process endpoint gives one transaction and one set of balance rows.
- The same key with a changed amount returns 409 and changes nothing.
- A validation or processing failure writes nothing (no transaction, items, balances or idempotency record), and the same key then succeeds with a corrected payload.
- Update and process: a failure injected during balance application leaves the draft with its previous fields and items, still unprocessed.
- Parallel requests with the same key produce one result.

Implementation (2026-11-12, R1-09-A):
- `POST /api/transactions/process` and `PUT /api/transactions/:id/process` are in `TransactionResource.ts`. All five write paths in `TransactionService` share one `write()` path: `lockForPosting` → replay check → work → idempotency record, in one `runPosting` transaction. Save & Process chains the draft write (`insertDraft` / `replaceDraft`) with the posting step (`postStored`) used by `POST /:id/process`; there is no separate code path.
- `IdempotencyRecord` (migration `20261112000000_add_idempotency_record`) uses `key` as its primary key and a foreign key to `Transaction` with `ON DELETE CASCADE`, so deleting a draft or restoring a backup removes its records.
- `Idempotency.ts` hashes `{operation, targetId, payload}` with SHA-256 after normalization (money as 2-dp strings, sorted keys, items in order; client `id` and `processed` ignored).
- Keys: required on both Save & Process endpoints, optional on draft create/update and `POST /:id/process`. 1–64 characters of `[A-Za-z0-9._:-]`; **case-insensitive**, because the column uses MySQL's default collation.
- Responses: a new write answers 201 (create, create-and-process, process) or 200 (update, update-and-process). A replay answers 200 with the stored transaction and an `Idempotent-Replayed: true` header. A key reused for a different request or operation answers 409 `IDEMPOTENCY_KEY_REUSED`.
- Concurrent same key: the second request waits on the first's locks and then replays. If both reach the record insert, the loser's unique-key violation rolls its whole attempt back and it replays the winner.
- Tests: `app/tests/saveAndProcess.integration.test.ts`; backup round-trip with records present in `app/tests/backupRestore.integration.test.ts`.
- **Moved to R1-17:** "the client sends an `Idempotency-Key` header on all four write operations". The current client never calls the Save & Process endpoints and doesn't need keys elsewhere; generating one key per user action and reusing it on retry belongs to R1-17's Save Draft / Save & Process / error-recovery work, which depends on this task. The acceptance criteria below are all server-side and pass.

### [x] R1-08 — Refund Eligibility and Limits (S)

Plan: Step 4 / FIN-005. Depends on: R1-01, R1-06. Fixes: D7, D11 (refunds).

- On create, update and process, check that `refundOfId` references a processed Expense and that the refund account follows the R1-01 rule.
- Compute the remaining refundable amount (original grand total minus processed refunds) inside the processing transaction, and reject if the refund would go over it.
- **Serialization:** processing a refund holds the `FOR UPDATE` lock on the original expense row (R1-06 `lockForPosting`) *before* reading the refund sum, and reads the sum with a plain read under that lock (READ COMMITTED; see the deviation recorded below). Competing refunds of the same expense therefore run one at a time, whatever their idempotency keys, and the second one sees the first one's committed amount.
- The check at create/update is advisory, for fast feedback. The check under the lock at process time is the authoritative one.
- Expose the remaining amount so the refund UI can show it and cap the input: a field on `GET /api/transactions/:id`, or a small endpoint.

Acceptance:
- Tests: a refund of a non-expense is rejected, a refund of an unprocessed expense is rejected, a full refund is accepted, and a refund one cent over the remaining amount is rejected.
- Tests: two partial refunds that together exceed the original are rejected when the second is processed.
- Concurrency test: two refund drafts of the same expense that each fit on their own but together exceed it are processed in parallel with different idempotency keys. Exactly one succeeds, the other is rejected, and the total refunded never exceeds the original grand total. Repeat with create-and-process.

Decisions (2026-11-11):
- Rules live in `app/src/transaction/RefundRules.ts`. `assertRefundAllowed` runs on create, update and process; at process it runs after `lockForPosting` has locked the original expense.
- **Deviation from the spec above:** the processed-refund sum is a plain read, not `FOR UPDATE`. A locking read also locks sibling refund drafts, which a competing refund holds while it waits for the original's lock, so two parallel refunds deadlocked (MySQL 1213, surfaced as a code-less 409). The original's row lock already serializes every refund of it, and READ COMMITTED (R1-06 follow-up) makes the plain read see each committed refund.
- Status codes: no `refundOfId` → 400; original is not an Expense → 400; refund account is not the original pay account → 400; original not processed → 409; over the remaining amount → 409. Each refund-rule rejection carries a `PostingErrorCode` (`REFUND_*`), returned as `code` in the error body next to `name` and `message`.
- Remaining amount is exposed as `GET /api/transactions/:id/refundable` → `{ transactionId, grandTotal, refunded, remaining }`. The refund dialog shows it, blocks totals above it, locks the deposit account to the original pay account, and the Refund button is disabled on unprocessed expenses.
- Because a refund must go to the original pay account, parallel refunds of one expense also serialize on that account's row lock. The original-expense lock stays as the documented serialization point.
- Processing re-runs `TransactionValidator` on the stored draft, so a draft written outside the API (e.g. by a restore) can't post without passing the same rules; a Refund with no `refundOfId` is rejected with 400.
- The refund dialog shows the server's error. If the draft was saved but processing failed, it names the draft and retries by updating it rather than creating another one.
- Closed by R1-09-A (2026-11-12): the stored-draft concurrency test now sends a different `Idempotency-Key` per refund, and `saveAndProcess.integration.test.ts` repeats it with create-and-process. Both hold the first refund after it has locked the original, wait for MySQL to report the second one's lock wait, then release. The rejected request leaves no transaction, balance rows or idempotency record.

### [x] R1-09 — Processed Immutability and Error Contract (S)

Plan: Step 4 / FIN-008 essentials. Depends on: R1-05, R1-06.

- Update, delete and process all check `processed` from the database, never from the request.
- Standardize status codes: 400 for validation, 404 for not found, 409 for state conflicts (already processed, idempotency mismatch, back-dating if rejected).
- Make validation errors include a `field` (e.g. `grandTotal`, `items[2].lineTotal`) so Phase 2 can show errors next to fields. Extend `BadRequestError` / `AppError` without breaking existing handlers.

Implementation (2026-11-11): update, delete and repeat process now return 409 from stored state; missing transactions return 404. `AppError` supplies machine-readable `code`, and validation paths supply `field` through `handleAsync`. `transactionWrites.integration.test.ts` checks 409 state conflicts without writes and 400 field errors over HTTP. Existing back-dating tests cover its 409. Closed by R1-09-A (2026-11-12): a key reused with a changed payload, another operation or another target returns 409 `IDEMPOTENCY_KEY_REUSED` and leaves the transaction, items, balances and record unchanged. Processed transactions are also rejected (`TRANSACTION_PROCESSED`) through `PUT /:id/process`.

### [x] R1-09-A — Close Phase 1 Acceptance Gaps (L)

Plan: Step 4 / FIN-003, FIN-004, FIN-005, FIN-008. Depends on: R1-06. Complete before R1-10; close R1-07, R1-08 and R1-09 only when their own acceptance criteria pass. This follow-up collects the gaps found in the R1-01–R1-09 review; it does not replace the original task criteria.

- **R1-06 concurrency evidence:** make the same-account and opposite-direction transfer tests force a real overlap: hold one posting after it acquires its locks, wait for MySQL to report the other posting's lock wait, then release. Assert HTTP status and `code`, final balances, balance-row counts and processed state. Temporarily remove the relevant lock and confirm at least one test fails, then restore it. Update the R1-06 serialization notes to describe the actual `READ COMMITTED` strategy and its limits.
- **R1-07 operations:** add `POST /api/transactions/process` and `PUT /api/transactions/:id/process`, reusing the existing create/update and posting logic inside one interactive transaction. Add the `IdempotencyRecord` model with a new additive migration, canonical SHA-256 request hashing, `Idempotency-Key` handling, same-key replay, changed-payload/operation 409, and concurrent-key conflict handling. Record in `docs/OPERATIONS.md` that idempotency records are excluded from backup/restore.
- **R1-08 remaining test:** run two create-and-process refunds against one expense with different keys and a forced lock overlap. Each refund must fit alone but exceed the remaining amount together; exactly one succeeds, the other returns the refund-limit 409 `code`, and the rejected request leaves no transaction, items, balance rows or idempotency record.
- **R1-09 remaining contract:** test idempotency-key reuse with a different payload and operation through HTTP. Assert 409 and its `code`, plus unchanged transaction, items, balances and idempotency record. Include the new process endpoints in the processed-immutability checks.
- **Resolve a spec conflict first:** R1-07 says the key is sent on "all four write operations" (create, update, and the two Save & Process endpoints), but R1-06 says a client retries `POST /:id/process` "with the same idempotency key", and R1-08's concurrency test processes drafts "with different idempotency keys". Decide and record whether `POST /:id/process` accepts `Idempotency-Key`. **Decided (2026-11-12): optional there.** With a key, a retry replays 200; without one, the existing `TRANSACTION_PROCESSED` 409 applies. The same key on a different draft is a 409 `IDEMPOTENCY_KEY_REUSED`.
- **Key contract details** from R1-07 that the bullets above leave implicit:
  - Missing key on either Save & Process endpoint → 400 with `field: "Idempotency-Key"`. A key longer than 64 characters → 400. Draft create and update work with or without a key.
  - Same key and same request → **200** with the current stored transaction (not 201), and nothing written.
  - Different requests that normalize to the same canonical form (e.g. `10` vs `10.00`, different JSON key order) produce the same hash and replay; the order of items does change the hash.
  - The idempotency-mismatch 409 has its own `code` (e.g. `IDEMPOTENCY_KEY_REUSED`), distinct from `TRANSACTION_PROCESSED`, `STATE_CONFLICT` and `POSTING_CONFLICT`.
  - A lock conflict (`POSTING_CONFLICT`) on a Save & Process request does not consume the key: retrying with the same key succeeds.
- **Update-and-process locking:** `lockForPosting` locks the union of the stored and the new account IDs (R1-06). Test an update-and-process that moves the draft to a different account: both accounts are locked, and only the new one is posted.
- **Refunds through the new endpoints:** create-and-process and update-and-process run the same validator and refund rules as `POST /:id/process`. For create-and-process, the original-expense lock comes from the payload's `refundOfId`. Test one over-limit update-and-process refund as well as the create-and-process concurrency case.
- **Docs consistency:** the R1-08 serialization bullet still says the refund sum is read "with a locking read"; reword it to match the recorded deviation (plain read under the original's lock).

Acceptance:
- [x] Both Save & Process endpoints are atomic; an injected failure leaves no partial state, and update-and-process preserves the draft's previous fields and items.
- [x] Repeating either Save & Process request with the same key writes nothing and returns 200 with the stored transaction; a changed payload or operation returns 409 with its own `code`; a failed request (validation, posting rule or lock conflict) does not consume the key and a corrected retry with it succeeds; concurrent requests with one key produce one result.
- [x] The key contract is enforced and tested: a missing key on Save & Process gives 400, an over-long key gives 400, equivalent requests hash the same, and the decision on `POST /:id/process` keys is recorded and tested.
- [x] Update-and-process locks both the stored and the new accounts, and refund rules apply on both Save & Process endpoints.
- [x] The R1-06 and R1-08 concurrency tests observe a real MySQL lock wait before releasing the held posting, and the lock-removal check demonstrates that the tests detect a broken protection.
- [x] HTTP rejection tests assert status, `code`, and no writes; R1-08 create-and-process refund concurrency and R1-09 idempotency-mismatch cases pass.
- [x] The R1-06 design notes and `docs/OPERATIONS.md` match the implemented behavior; the original R1-07, R1-08 and R1-09 criteria are reviewed and ticked only when each passes.
- [x] `scripts/run-backend-tests.sh` and the required lint, typecheck, format and build checks pass in both `app/` and `client/`.

Verification (2026-11-12): 244 backend tests pass; lint, typecheck, format and build pass in `app/` and `client/`. Each protection was broken on purpose and the tests caught it:
- account locks removed → 6 tests fail, including both R1-06 tests, the lock-conflict, concurrent-key and move-account tests;
- update-and-process locking only the new accounts → the move-account test fails;
- replay check disabled → 8 tests fail;
- same-key race handling removed → the unique-key race test fails;
- create-and-process not locking the original expense → the parallel refund test fails.

Observation: with the replay check disabled, Jest reported its failures but then did not exit until killed, and `--detectOpenHandles` attributes no handle. Passing runs and the other mutations exit normally. If a real failure ever hangs the harness, add `--forceExit` to the test command.

### [x] R1-10 — Phase 1 Test Completion (M)

Plan: Step 4 / FIN-008 essentials. Depends on: R1-02 … R1-09-A. Can be written alongside each task.

- [x] Deterministic posting tests for every transaction type and account-type combination in the matrix. Unit: `BalanceEffects.test.ts`. Over HTTP: `postingMatrix.integration.test.ts` runs all 58 accepted and rejected matrix cells through each of `POST /:id/process`, `POST /process` and `PUT /:id/process` (174 tests). Accepted cells check exactly which accounts got balance rows and every account's new latest balance. Rejected cells check status, `code` and that nothing was written. Fixed dates keep the results independent of the run date.
- [x] Rollback tests for create, update, process, create-and-process and update-and-process:
  - create: `retryAndRollback` "removes the inserted transaction and items when a later step fails";
  - update: `transactionWrites` "leaves the transaction and its items unchanged when item insert fails";
  - process: `processingConcurrency` "rolls back the claim and first transfer leg when the second leg fails";
  - create-and-process: `saveAndProcess` "leaves nothing behind when a balance write fails";
  - update-and-process: `saveAndProcess` "keeps the draft's previous fields and items when posting fails".
- [x] Repeated-request tests for process, create-and-process and update-and-process, including key reuse with a different payload (409):
  - `saveAndProcess` replay and key-reuse cases for create-and-process and for keyed `POST /:id/process`;
  - `retryAndRollback` "key reuse aimed at update-and-process" (changed payload, another draft, and the other four operations) and "does not process a draft with a key that a create-and-process already used".
- [x] Concurrency tests for double processing, for concurrent postings on the same account, and for concurrent refunds over the limit (R1-06, R1-08). Double processing is now forced: `retryAndRollback` holds the first posting and waits for MySQL to report the second request's lock wait, both for process vs process and for process vs update-and-process. Same-account postings and refund concurrency are in `processingConcurrency`, `refunds` and `saveAndProcess`.
- [x] Refund limit tests: `refunds.integration.test.ts` and the refund cases in `saveAndProcess.integration.test.ts`.
- [x] Keep or update the existing tests in `app/tests/`. Don't delete coverage. No test was removed:
  - `transactions.integration.test.ts`: the two status-only rejection tests now also assert `ACCOUNT_TYPE_NOT_ALLOWED`, no balance rows and an unprocessed draft, and a test name that said 400 now says 409.
  - `saveAndProcess.integration.test.ts`: dates pinned. It hardcoded postings to 2026-11-12 against starting balances dated "today", so from 2026-11-13 on every posting failed as `BACKDATED_TRANSACTION`.

Verification (2026-12-04): 423 backend tests pass in 19 suites; lint, typecheck, format and build pass in `app/` and `client/`. Each protection was broken on purpose and the new tests caught it:
- Credit expense sign flipped → "Expense paid from Credit" fails through all three endpoints;
- Transfer counterparty account-type check removed → 9 "Transfer … → Credit" rejections fail;
- `processed: false` condition removed from the processing claim → the forced double-process test fails;
- draft insert moved outside the posting transaction → the create-rollback test fails;
- key-mismatch check in `findReplay` disabled → both update-and-process key-reuse tests fail. Jest then hung after reporting, as noted under R1-09-A.

### Phase 1 Gate

Signed off 2026-12-04.

- [x] A failed operation leaves no partial transaction, item or balance state. There is an injected-failure rollback test for each of the five writes (listed under R1-10). Every rejected matrix cell in `postingMatrix` also asserts that counts and balances are unchanged.
- [x] Repeating the same process, create-and-process or update-and-process request cannot apply balances twice. Covered by the `saveAndProcess` replay tests (200, nothing written), the keyed `POST /:id/process` replay, unkeyed repeats returning `TRANSACTION_PROCESSED`, and the forced double-process tests in `retryAndRollback`.
- [x] Update-and-process failure leaves the draft exactly as it was stored. Covered by `saveAndProcess` "keeps the draft's previous fields and items when posting fails" and the update-and-process rejections in `postingMatrix`, which compare the full stored row and its items.
- [x] Concurrent postings on the same account, and concurrent refunds of the same expense, can't lose balance effects or exceed the refundable amount. Covered by `processingConcurrency` (same account, opposite-direction transfers), `refunds` "processes only one of two parallel refunds" and `saveAndProcess` "processes only one of two parallel create-and-process refunds". All of them force a real lock wait, and the R1-09-A mutation checks show they catch a missing lock.
- [x] Every supported transaction type passes deterministic posting tests. Covered by `BalanceEffects.test.ts` (unit) and `postingMatrix.integration.test.ts`, which runs all 58 matrix cells through all three posting endpoints.
- [x] Processed transactions are immutable through every endpoint. `PUT /:id` and `DELETE /:id` are covered in `transactionWrites`, repeat `POST /:id/process` in `transactions`, `transactionWrites` and `saveAndProcess`, and `PUT /:id/process` in `saveAndProcess`. `POST /process` always creates a new row.
- [x] `scripts/run-backend-tests.sh` and all quality gates are green. 423 tests in 19 suites; lint, typecheck, format and build pass in `app/` and `client/` (2026-12-04).

---

## Phase 2 — Manual Entry Rescue (R1B)

Goal: entering and processing a simple expense takes under 20 seconds, with no nested item dialogs. The existing dialogs stay until parity is verified (R1-20).

### [x] R1-11 — Baseline Measurements (S)

Plan: Step 9, 22. Depends on: nothing. Can start in parallel with Phase 1.

- [x] Time how long a simple expense and an itemized expense take to enter and process with the current dialogs. These are the user's own times from daily use (2026-12-05), not stopwatch runs; see "Entry with the current dialogs" under Measurements.
- [x] Record the transaction list load time and the create/process mutation times at the current data volume. There is no retained database on this machine, so the volume is `app/prisma/seed_transactions_with_inits.sql` (104 transactions, 191 items) loaded into a disposable database. Load at larger volumes is deferred (single user; pagination stays in R3).
- [x] Save the numbers in this file under "Measurements" so R1-21 can compare against them. `scripts/measure-api-timings.sh` reproduces the API numbers.

### [x] R1-12 — Transaction Workspace Route (M)

Plan: Step 5 / DOM-008 (quick-entry portion). Depends on: nothing. Can start in parallel with Phase 1.

- [x] Add routes such as `/transactions/new` and `/transactions/:id` that render a full-width, responsive workspace instead of a dialog.
  - Both routes render `components/transaction/workspace/TransactionWorkspace.tsx`. The list's **New Transaction** button and each row's **Open** action lead there.
  - An id that isn't a positive safe integer (letters, 0, or digits past `Number.MAX_SAFE_INTEGER`, which would round to another id or to Infinity), or that the server answers with 404, shows "not found" without calling the API for that id. A load failure shows the server's message with **Retry**.
  - Checked in headless Chrome at 1440 px and 390 px. On phones the app shell used to keep the 270 px sidebar open on every page, and the ☰ button did nothing. The sidebar is now a drawer below the `md` breakpoint, opened by ☰ and closed after you pick a page (separate commit).
  - Tests: `TransactionWorkspace.test.tsx` covers ?type=, not-found, the load failure with retry, back to the list and the row's Open action. `Sidebar.test.tsx` covers the drawer.
- [x] Primary actions are **Manual Entry** and **Scan Receipt**. They form an entry-mode choice (a radio group), not buttons. Manual Entry is shown selected, the only mode in Release 1. Scan Receipt is unavailable, with "Coming in Release 2." as its accessible description. Test: "shows Manual Entry as the selected mode, and Scan Receipt unavailable with the reason".
- [x] Expense is the default type. The other types sit behind a compact selector: one "Type" select listing Expense (selected by default), Income, Transfer and Credit payment, the same types the classic dialog offers. Refunds start from a processed expense, and starting balances from account setup; R1-16 decides where those live. `?type=` can preselect a type. Tests: "offers every type in one select, with Expense selected by default" and "starts as the type in ?type=…".
- [x] The same workspace is used to edit drafts and to view processed transactions (read-only, with a Refund action for processed expenses).
  - A draft shows its fields, totals and items, plus **Edit in classic form**. Editing in the workspace itself arrives with R1-13 and R1-17.
  - A processed transaction is marked read-only and offers no edit. **Refund** appears only on processed expenses and opens the existing refund dialog.
  - Tests: the draft, processed-expense and processed-income cases.
- [x] `TransactionDialog`, `TransactionItemDialog` and `TransactionRefundDialog` stay reachable until R1-20. The list keeps **Add (classic)**, edit, delete and refund; the workspace opens the classic form for new entries and drafts. Test: "keeps the classic form reachable".

Verification (2026-12-05): 20 client tests pass (the first in the client; `src/setupTests.ts` and a Jest `moduleNameMapper` in `client/package.json` let CRA's Jest load React Router 7). Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`. Eight behaviours were broken on purpose and the tests caught each one: Scan Receipt enabled; Refund offered on any processed type; route ids not validated; ids past the safe integer range accepted; a default type other than Expense; a 404 treated as an error; the drawer not closing after navigation; the drawer always open.

### [x] R1-13 — Quick Expense Entry (M)

Plan: Step 6. Depends on: R1-12.

Decisions (2026-12-05):
- **Category stays on items.** A transaction has no category column; only `TransactionItem` and `Product` do. The spec forbids a summary item, so category is set per item in R1-15. There is no migration.
- **R1-13 includes a basic Save Draft.** It sends `POST /api/transactions` for a new expense, keeps the form and shows the server's message on failure, and goes to the saved draft on success. R1-17 still adds Save & Process, idempotency keys, per-field server errors and editing drafts in the workspace.

- Required fields: date (defaults to today), pay account, total.
- Optional fields, collapsed by default: store, person, subtotal/tax, notes, category.
- **Totals rule: the total is the source of truth.** It is the number on the receipt and the amount charged to the account.
  - The user always enters **total**, and may optionally enter **tax** (default `0`).
  - **Subtotal is derived** as `total − tax` and shown read-only. It is never typed.
  - Tax must be `≥ 0` and `< total`, so the subtotal stays `> 0` as the validator requires. Otherwise show a field error on tax.
  - The request always sends all three, with `grandTotal = total`, `taxTotal = tax` and `subtotal = total − tax`, computed to 2 dp. The backend re-checks `grandTotal = subtotal + taxTotal` with decimals (R1-02) and remains authoritative.
  - Item rows (R1-15) never change the total. They only affect allocated and unallocated amounts.
- Don't create a summary item.
- On open, focus the first incomplete required field. Enter should submit where that's safe.
- Keyboard-only entry must work from start to finish.

Acceptance (code in `client/src/components/transaction/workspace/`; tests in `quickExpense.test.ts` for the pure rules and `QuickExpenseForm.test.tsx` for the form):
- [x] Required: date (defaults to today in local time), pay account (active accounts, alphabetical) and total. With any of them missing, Save shows each field's error, moves focus to the first one and sends nothing. Tests: "starts with today's date…", "lists only active accounts…", "refuses to save without the required fields…".
- [x] Optional fields are collapsed under **More details**: store, person, tax (with the derived subtotal) and notes. Category is per item (see Decisions). Test: "keeps store, person, tax and notes under More details…".
- [x] Totals rule:
  - Total and tax are parsed into integer cents, with at most 2 decimals and a comma accepted as the decimal mark. Amounts past Decimal(10,2) are rejected.
  - Subtotal = total − tax is shown read-only and is never an input.
  - Tax must be ≥ 0 and < total, or the tax field shows the error; Save opens the details to show it.
  - The request always sends `grandTotal` = total, `taxTotal` = tax (0 when blank) and `subtotal` = total − tax.
  - Tests: the `parseMoney`, `validateQuickExpense`, `amountsOf` and `buildQuickExpense` suites (including 0.1 + 0.2 = 0.30), "shows the derived subtotal…", "rejects tax that isn't below the total…" and "sends the optional details and the split total…".
  - The exact request (19.99 = 17.39 + 2.60, no items) was also sent to the real API on a disposable database. Create returned 201 with the amounts unchanged, and processing added 19.99 to the credit balance.
- [x] No summary item: every request sends `items: []`, which the tests assert.
- [x] On open, focus goes to the first required field without a value: pay account, since the date is pre-filled. Enter submits from the text fields. In an open picker, Enter picks the highlighted option and does not submit; the test checks no request was sent. Notes is multi-line, so Enter adds a line there. Tests: "starts with … the cursor in the first empty required field", "can be filled in and saved with the keyboard alone".
- [x] Keyboard-only entry: type to filter the account, Enter to pick it, Tab to Total, type the amount and press Enter to save. The request is checked, and the page moves to the saved draft. Test: "can be filled in and saved with the keyboard alone".
- [x] No silent failures:
  - A failed save keeps every field and shows the server's message; retrying works. Test: "keeps what was typed and shows the server's reason…".
  - A synchronous guard (a ref, set before the request starts) lets only one save run at a time, even for submits in the same tick before React re-renders. While it runs the button reads "Saving…" and is disabled. Test: "sends one request however often Save is pressed while saving", which submits three times in one tick and again while saving.
  - If accounts can't be loaded, an error says so, and that the expense can't be saved until they load, with **Retry**; an empty picker no longer passes for "no accounts". Stores or people failing gives a warning; the expense can still be saved. Tests: "says when accounts can't be loaded…", "warns when optional lists can't be loaded…".
- Other types keep the classic-form notice until R1-16. Itemized expenses link to the classic form until R1-15. Tests: "shows the quick expense form for Expense…", "keeps the classic form for the types the workspace can't enter yet".

Verification (2026-12-05): 60 client tests pass. Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`. Checked in headless Chrome at 1440 px and 390 px. Eight rules were broken on purpose and the tests caught each one: the subtotal ignoring tax; the tax-below-total rule removed; the in-flight guard removed; the guard relying on React's saving state instead of the ref; the guard not reset after a failed save; a failed save swallowed; the list-failure alert never shown; focus on open removed. The first run of the in-flight check passed while broken, because the test counted requests before a duplicate could start. The test now waits before counting.

### [x] R1-14 — Remembered Defaults and Recent Ranking (S)

Plan: Step 6. Depends on: R1-13.

- [x] Remember the last used pay account and person in `localStorage`, wrapped in try/catch and falling back silently.
  - `workspace/entryDefaults.ts` keeps them under `persofi.quickExpense.lastUsed`, written only after a successful save. Reading ignores missing, corrupt or ill-typed values (ids must be positive safe integers), and every storage access sits in try/catch.
  - The quick expense form starts with them, so focus lands on Total. A remembered id counts only once its list has loaded and confirmed it as active. Validation, the request and what gets remembered all use the ids the pickers show. So a remembered account or person is never sent while its list is still loading, after the list failed, or after it was deactivated or deleted (review fix).
  - Tests:
    - `entryDefaults.test.ts`: round trip, empty, four bad stored values, and storage that throws.
    - `QuickExpenseForm.test.tsx` "remembered defaults (R1-14)": prefill with focus on Total; stale ids dropped; nothing sent before the lists confirm the ids, or after a list failed (account blocked, person left out); remembered on success only, not on a failed save; the form still works with storage blocked.
- [x] In the account and store pickers, show recently used entries (from recent transactions) above the full alphabetical list.
  - Up to 5 ids come from the loaded transaction list: newest date first, the later id winning a same-day tie, drafts included.
  - A **Recent** group (in recency order) comes first, then **All accounts** / **All stores** with the rest, alphabetical. A recent entry isn't repeated in the second group. If transactions can't load, the pickers just stay alphabetical.
  - Tests: `recentIds` and `rankByRecent` in `entryDefaults.test.ts`; "recent ranking (R1-14)" in `QuickExpenseForm.test.tsx` (accounts, stores, and the fallback when nothing is recent).

Verification (2026-12-05): 82 client tests pass. Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`. Seven rules were broken on purpose and the tests caught each one: remembered values not read; a stale remembered account kept; remembering before the save succeeds; account ranking not applied; store ranking not applied; storage read errors not caught; recency sorted oldest first. After the review fix, three more: the raw remembered ids validated and sent (the reported bug); the person not checked against its list; the unchecked person remembered.

### [x] R1-15 — Inline Optional Itemization (L)

Plan: Step 7. Depends on: R1-12, R1-03 (allocation logic).

Decisions:
- **Unit price and line total follow each other.** Whichever the user typed last drives the other: typing a unit price sets line total = qty × price, and typing a line total sets unit price = line total ÷ qty, both rounded half-up to the cent. A receipt gives one or the other. When the division doesn't come out even (3 for 10.00 → 3.33), the row is marked for review, as the backend would mark it.
- **Amounts are ≥ 0 and quantities > 0, at most 2 decimals** (the columns are Decimal(10,2)). Discount lines with negative amounts are not supported yet; lower the line total instead.
- **Enter creates the next row; Tab doesn't.** Enter goes description → qty → unit price → line total → next row (added at the end). Tab follows the normal order through the row, including the pickers. **Add item (optional)** and **Clear items** sit below the rows, so Tab from the last row's Brand reaches them (review fix), and keyboard users can always leave the rows. There's no separate "Items" heading; the button's "(optional)" says it (user request). In a closed picker Enter also goes to the next row; in an open one it picks the option.
- **Brand lists all active brands.** The client has no variant → brand link (the backend has a TODO for it), so the list isn't narrowed by variant.
- Picking a variant fills in its product's category if the row has none. A blank description falls back to the variant's label when saving.

- [x] Editable item rows: description, quantity, unit price, line total, category, variant, brand. Categories and variants offer only active entries. Tests: "sends the rows with the expense…", "offers only active categories and variants".
- [x] Row actions: add, duplicate, remove, and **Clear items** for all rows, with **Undo**. Focus goes somewhere sensible after each action. Test: "duplicates and removes rows, and clears them all with undo".
- [x] Line totals recalculate as you type. Allocated, unallocated and the status (Not itemized / Partly itemized / Needs review / Fully itemized) are shown against the subtotal (total − tax).
  - `itemRows.ts` `allocationOf` mirrors the backend's `computeAllocation`, in integer cents (BigInt for qty × price). `itemRows.test.ts` repeats the cases of `app/tests/TransactionAllocation.test.ts`. The weighted case uses 0.45 instead of 0.455, because the column holds 2 decimals.
  - Client values are display-only; the request carries the amounts and the backend decides.
  - Tests: the `itemRows.test.ts` suites; "recalculates line totals as you type…", "marks items over the subtotal, or a line total that isn't qty × price, for review".
- [x] A raw description with no mapping is kept as typed. Tests: "keeps a raw description that maps to nothing", and "MYSTERY SKU 4471" in "sends the rows with the expense…".
- [x] Stable client row ids (`row-N`, never sent) are the React keys and the focus targets. Tests: "lets Tab run through a row and from the last row's Brand on to Add item" (which also checks that Tab adds no row); "keeps each row's identity (stable client ids)…", which checks that the same input element survives removing a row above it; "moves through a row with Enter and starts the next row, without submitting".
- [x] An unallocated amount never blocks Save: rows that leave 19.52 unallocated save, and so do rows over the subtotal. Blank rows are left out. Rows that are filled in but incomplete (no description or variant, no amount, a bad quantity) block Save with the reason on the field. Focus goes to the first one, after the main fields' errors, and nothing is sent. Tests: "sends the rows with the expense…", "refuses incomplete rows…", "checks the main fields before the rows", "keeps the rows after a failed save".
- Item ids follow the R1-14 rule: a category, variant or brand is sent only while its active list offers it (`buildItems`: "never sends an id the form's lists don't confirm"). If categories, products or brands fail to load, the form warns with Retry and still saves.
- The "Need item rows? … use the classic form" link is gone from the workspace. The classic dialog stays reachable from the list (**Add (classic)**) until R1-20.

Verification (2026-12-05):
- 116 client tests pass. Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`.
- Ten rules were broken on purpose and the tests caught each one:
  1. index keys instead of stable ids;
  2. Enter in a row submitting the form;
  3. Enter in an open picker moving on;
  4. items over the subtotal not flagged;
  5. a line mismatch not flagged;
  6. truncating instead of rounding half-up;
  7. a typed line total not driving the price;
  8. incomplete rows not checked;
  9. no variant-label fallback;
  10. Undo not restoring.
  11. After the review fix: **Add item** moved back above the rows.

Open, outside this task:
- The backend doesn't validate item quantity (`Number(body.quantity)`; a missing or negative one isn't rejected with a 400). The workspace always sends a valid one, but the API should check it too.
- The saved-transaction view lists items but not allocation or status: the backend doesn't return `computeAllocation`.

### [x] R1-16 — Other Transaction Types in the Workspace (M)

Plan: Step 5, exit criteria. Depends on: R1-12, R1-08.

Decisions (2026-12-05, with the user):
- **Starting balance stays in account setup.** An account gets its Init_Balance when it is created (`AccountDialog`). The workspace doesn't offer it.
- **A workspace refund saves a draft**, like the other types, so the client never saves and processes in two calls (R1-17's rule). The classic dialog's one-click refund stays on the processed expense's page as **Refund now (classic)** until R1-17 adds Save & Process.
- The refund limit mirrors the backend's: refund total ≤ remaining. The classic dialog's extra client-only caps (refund subtotal ≤ original subtotal, tax ≤ original tax) aren't backend rules and are not copied. Tax follows the expense rule (< total).

- [x] Income, Transfer and Credit payment are entered in the workspace with one form, `AmountEntryForm` (pure rules in `otherTypes.ts`).
  - Each account picker offers only the active account types the posting matrix §5 allows on that side:
    - Income: Deposit to = Debit/Cash/Saving.
    - Transfer: From and To = Debit/Cash/Saving.
    - Credit payment: Pay from = Debit/Cash/Saving; Credit card = Credit.
  - Transfer's source is disabled in its To list, and picking the same account on both sides is refused.
  - The request carries the amount in `amount` and 0 for the expense totals; Income sends no pay account.
  - It keeps the quick-expense patterns:
    - focus on the first empty field;
    - Enter submits;
    - a synchronous duplicate-submit guard;
    - the server's message on failure, with the form kept;
    - accounts failing to load shown with Retry;
    - a warning when no account fits a side;
    - only accounts the pickers show are sent.
  - The classic-form notice for these types is gone.
  - Tests:
    - `otherTypes.test.ts`: account sides per §5, validation, building.
    - `OtherTypeForms.test.tsx`: the Income, Transfer, Credit payment, and "saving and loading problems" suites.
    - `TransactionWorkspace.test.tsx`: "enters %s in the workspace, with no classic form".
- [x] Refund shows the original transaction and the remaining refundable amount, and caps the input (R1-08).
  - It is opened by **Refund** on a processed expense, at `/transactions/new?type=Refund&refundOf=<id>`.
  - It shows the original (summary, items) and "X of Y is left to refund (Z already refunded). Draft refunds don't count until they are processed."
  - Refund total is capped at the remaining amount ("Only X is left to refund", or "Nothing is left to refund"). **Refund all X** fills it in, tax is optional, and the subtotal is derived.
  - The money goes back to the original's pay account, shown as "Goes back to"; store and person are kept.
  - If the remaining amount can't load, a warning offers Retry and saving still works; the server's limit check decides and its message is shown.
  - A draft or a non-expense, a missing id, or a load failure each get a message and no form. An unusable `refundOf` falls back to Expense without a request.
  - Tests: the "Refund" suite in `OtherTypeForms.test.tsx`; the refunds suite in `otherTypes.test.ts`; "opens the refund form for ?type=Refund…", "falls back to Expense when the refund names no usable expense id", and "opens the workspace refund form from a processed expense's Refund" in `TransactionWorkspace.test.tsx`.
- [x] Initial balance: decided to stay in account setup (see Decisions).

Verification (2026-12-05):
- 156 client tests pass. Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`.
- Twelve rules were broken on purpose and the tests caught each one:
  1. Income offering a credit card;
  2. the same account allowed on both sides;
  3. Income sending a pay account;
  4. no duplicate-submit guard (amount form);
  5. no duplicate-submit guard (refund form);
  6. the source not disabled in To;
  7. the save error not shown;
  8. the refund not capped;
  9. the refund not going back to the original account;
  10. a draft or non-expense accepted as the original;
  11. Refund all filling the wrong amount;
  12. `refundOf` not validated.
- The exact request shapes were sent to the real API on a disposable database:
  - Income, Transfer, Expense, Credit payment and a 14.99 refund (13.04 + 1.95) each returned 201 on create and 201 on process.
  - Balances matched the posting matrix: Debit 1000 + 1500.50 − 250 − 10 = 2240.50; Cash 50 + 250 = 300; Credit 0 + 19.99 − 10 − 14.99 = −5.
  - Refundable went 19.99 → 5.00, and a 6.00 refund was refused with 409 `REFUND_EXCEEDS_REMAINING`.

### [x] R1-17 — Save Draft, Save & Process, and Error Recovery (M)

Plan: Step 8. Depends on: R1-07, R1-09, R1-13.

Decisions:
- **After a save, the saved transaction opens**, with a banner:
  - A Save Draft opens the draft in its workspace form, still editable ("Draft saved…").
  - A Save & Process opens the read-only view ("Processed: the balances are updated…").
  - There's no Save & New; **New Transaction** is one click from the list.
- **Drafts are edited in the workspace.** `/transactions/:id` for a draft opens its form (expense, income/transfer/credit payment, or refund) filled in as saved; a draft with details opens with them shown. Starting-balance drafts keep the summary. **Edit in classic form** stays as a secondary action until R1-20. The draft form is keyed by the draft's stored content. When the draft changes underneath it (e.g. saved from the classic editor), the form starts over from the stored values, so it never shows or saves back stale ones. A refetch of unchanged data keeps what was typed (review fix).
- **Enter saves a draft** (the safe action: no balance change). Save & Process is always a click.
- **The classic one-click refund is gone** from the expense page: Save & Process on the workspace refund replaces it (the R1-16 decision's end point).
- The server names no `field` for `BACKDATED_TRANSACTION` (checked against the API), so the client maps that code to the date field.

- [x] **Save Draft** calls `POST /api/transactions` for a new transaction or `PUT /api/transactions/:id` for an existing draft. Tests (`WorkspaceSave.test.tsx`): "Save Draft POSTs to /api/transactions with a key…", "saves an expense draft with PUT /:id…", "opens a refund draft in the refund form…".
- [x] **Save & Process** calls `POST /api/transactions/process` for a new transaction or `PUT /api/transactions/:id/process` for an existing draft, always as one request (`saveTransaction` in `api/TransactionsApi.ts`). Tests: "Save & Process is one POST to /process with a key…", "…processes it with PUT /:id/process", "opens an income draft in its form and processes it".
- [x] One idempotency key per submission (`useWorkspaceSave` in `workspaceSave.tsx`):
  - A retry of the same submission reuses the key: same button, no edits since.
  - An edit, or switching between the two buttons, starts a new submission with a new key.
  - After `IDEMPOTENCY_KEY_REUSED` the next attempt gets a fresh key.
  - A replayed success (200) counts as success.
  - Tests: "keeps the form after a network failure; a retry reuses the key, an edit or the other button gets a new one", "gets a fresh key after the server says the key was used for a different request", "treats a replayed save… as success", and in `QuickExpenseForm.test.tsx` "keeps what was typed and shows the server's reason…" (same key on retry).
- [x] Buttons stay in fixed positions: Save Draft, then Save & Process (`SaveActions`).
  - A disabled button shows the reason next to it, linked by `aria-describedby`. While saving it says so; when accounts can't load, it says so.
  - One save at a time, enforced by a synchronous guard. It's tested with two submits in one React batch, which only the guard can stop.
  - Tests: "disables both buttons with the reason when accounts can't load", "sends one request at a time, whichever button is pressed", and the R1-14 failed-list test.
- [x] Server errors show next to the matching field (using `field`, R1-09) and as a form-level message ("Save failed" alert), and the field gets focus.
  - Expense: date, pay account, total (for `grandTotal`/`subtotal`), tax, store, person.
  - Item errors (`items[i].description|quantity|unitPrice|lineTotal`) go to the i-th row that was sent, skipping blank rows.
  - Income/transfer/payment: date, from, to, amount. Refund: date, total, tax.
  - Other fields (e.g. `items[i].categoryId`, `refundOfId`, `Idempotency-Key`) appear in the form-level message only.
  - Focus goes to the named field: a main field, the store or person picker (opening the details), or the named input of the item row, including its pickers (review fix).
  - Tests: "shows a 409 next to the field it names and as a form message, keeping the draft editable", "puts an item error on the row that was sent at that position, skipping blank rows" (which checks the focus too), "focuses the Store picker when the server names the store…", "keeps what was typed and shows the server's reason…". Stale drafts: "starts the form over when the draft changes underneath it…", which edits an Income draft in the real classic dialog and checks the next Save Draft sends the new amount; and "keeps what was typed when the draft is refetched unchanged".
- [x] The form keeps its contents after any recoverable error, including network failures and 409s. A network failure says "Couldn't reach the server. Nothing was lost…". Tests: the network-failure and 409 tests above; "keeps the rows after a failed save".
- [x] After success, go to the saved transaction (see Decisions). Tests: the Save Draft and Save & Process tests above.

Verification (2026-12-05):
- 176 client tests pass. Lint (0 errors; the 70 warnings were all there before), typecheck, format and build pass in `client/`.
- Fourteen rules were broken on purpose and the tests caught each one:
  1. a new key on every attempt;
  2. an edit keeping the old key;
  3. switching buttons keeping the old key;
  4. no synchronous guard;
  5. existing drafts POSTed;
  6. process sent to the draft endpoint;
  7. no `Idempotency-Key` header;
  8. a reused-key error keeping the key;
  9. a server field not mapped to its input;
  10. an item error on the wrong row;
  11. expense drafts not editable in the workspace;
  12. the draft id dropped;
  13. buttons not disabled when accounts fail;
  14. `BACKDATED_TRANSACTION` not mapped to the date.
  15. After the review fixes, four more: no remount when the draft changes; a remount on every render; item errors not focused; store errors not focused.
- Real API on a disposable database:
  - Save & Process new: 201. The same key and body again: 200, replayed, with the balance applied once (Credit 12). The same key with another body: 409 `IDEMPOTENCY_KEY_REUSED`.
  - Draft POST 201 → PUT 200 → PUT /process 200, and its retry is replayed (Debit 1175).
  - Updating a processed transaction: 409 `TRANSACTION_PROCESSED`. Back-dated: 409 `BACKDATED_TRANSACTION` with no field. An unknown item category: 400 with field `items[1].categoryId`.

### [x] R1-18 — List Ordering and Drafts (S)

Plan: Step 9. Depends on: nothing on the backend; the UI needs R1-12. Fixes: D9.

- [x] Sort `GET /api/transactions` by `date desc, id desc` on the server. Remove any client re-sorting that conflicts with it.
  - `TransactionService.get` orders by `date desc, id desc`.
  - The client's sort is gone. It sorted by date *ascending*, despite its "newest first" comment. Filtering now lives in `transactionFilters.ts` and keeps the order it receives.
  - Tests: backend "GET /api/transactions → newest date first, the later id first on the same day" (three drafts created out of order, two on the same day; the whole list is also checked to be sorted). Client: "keeps the server's order and never re-sorts" and "keeps the server's order and marks each row Draft or Processed".
- [x] Show a Draft/Processed status chip, and add a Draft filter to `TransactionsFilter`.
  - The "Processed" ✓/✗ column is now "Status", with a "Draft" or "Processed" chip.
  - The "Unprocessed" checkbox is replaced by Status: All / Drafts / Processed (default All, so the default list is unchanged). The type field, which was labelled "Categories", is now labelled "Type".
  - The list defaults to dates from the first of this month, so older drafts could be invisible. When the dates hide drafts that match the other filters, an info alert says "N more drafts are outside the selected dates", with a "Show all dates" button.
  - Tests: "filters by status", "counts the drafts the dates hide, and only those that match the other filters", "filters to drafts or processed with the Status filter", "says how many drafts the dates hide, and shows them on request".
  - Review fix: a filter that shrinks the list while on a later page showed an empty table, because the shared `usePaginationController` kept the old page. The hook now moves to the last page that exists. This fixes every list that uses it, and deletions too. Test: "still shows the matches when a filter shrinks the list from a later page" (page 2 of All, then Drafts, then back to All on page 1).
- [x] Clicking a draft opens it in the workspace to resume.
  - Clicking a row opens `/transactions/:id`: a draft opens in the workspace form (R1-17), a processed transaction opens read-only. The existing "Open transaction N" button stays as the keyboard path.
  - The expand toggle and the action buttons don't open the row. The toggle now has a label ("Show/Hide items of transaction N"), and the items row spans all 10 columns (it said 8).
  - Tests: "opens a draft in the workspace when its row is clicked", "doesn't open the row when its own buttons are used".

Verification (2026-12-05):
- Backend: 424 tests in 19 suites pass. Client: 186 tests pass. Lint (0 errors; the warnings were all there before: 69 in the client, one fewer after the review fix, and 42 in the app), typecheck, format and build pass.
- Rules broken on purpose, each caught by the tests:
  1. no server `orderBy`;
  2. the old ascending client sort put back;
  3. the Drafts filter ignored;
  4. the Processed filter ignored;
  5. hidden processed transactions counted as drafts;
  6. the chip always "Draft";
  7. a row click doing nothing;
  8. the toggle click also opening the row;
  9. action clicks also opening the row;
  10. "Show all dates" doing nothing;
  11. the hint never shown.
  12. After the review fix, two more: the page not clamped; the page clamped but not stored, so the old page came back.

### [x] R1-19 — Narrow React Query Caching (S)

Plan: Step 9. Depends on: R1-17.

- [x] Replace the blanket `invalidateQueries(["transactions"])` in `useTransactions.ts` with targeted cache updates after create, update, process and delete. Invalidate `balances` only after process.
  - Every write already answers with the stored transaction (`getById`, the same shape as the GET). `hooks/transactionCache.ts` puts that answer into the list, at the place the server's order (date desc, id desc) would put it, and into the transaction's own entry.
  - Delete takes the transaction out of the list and stores its entry as `null`, the "not found" value.
  - Process also invalidates `balances`. A processed refund also invalidates its expense's refundable amount, which the blanket invalidation used to cover.
  - Nothing else is refetched. The legacy `updateTransaction`/`processTransaction` calls now return the server's answer instead of dropping it.
  - Tests:
    - `transactionCache.test.ts` (8): order, replacement, a list never loaded, what is and isn't invalidated for a draft, a process, a processed refund and a delete.
    - Over the fake server: "a save is one request: the list and the saved transaction come from its answer" (no GET at all after Save Draft), and "processing from the list updates the row from the server's answer, without reloading the list".
    - R1-17's classic-edit test still passes, so a changed draft still remounts the form.
  - Review fix: a GET that started before a write could land after it and put the older state back, for example a processed transaction shown as a draft, or a deleted draft back in the list.
    - Before writing, the list and the transaction's entry now await `cancelQueries` for any fetch in flight.
    - If the list was still on its first load, there's nothing to patch, so it is fetched again rather than left empty.
    - The mutation hooks return this promise, so `mutateAsync` (and the workspace's navigation) waits for the cache to be written.
    - Tests: "can't put a draft back after it was processed", "can't bring a deleted draft back", "loads the list again when the write lands during its first load". Each uses a real `QueryClient` and GETs answered only after the write.
- [x] Set a short `staleTime` for transactions and a longer one for reference data (accounts, stores, persons, categories, products, brands).
  - `hooks/staleTimes.ts`: 30 s for the list, a transaction and its refundable amount; 5 min for the six reference lists. Their own mutations still invalidate them.
  - A restore replaces everything behind the cache, so Settings now invalidates every query after a successful restore. Its message no longer asks for a page refresh.
  - Tests: the "fetches each reference list once…" test checks each list and the draft are still fresh after loading. `Settings.test.tsx`: "refetches every cached list after a successful restore", "keeps the cache when the restore fails".
- [x] Remove duplicate reference-data subscriptions in nested forms. Fetch once in the workspace and pass the data down.
  - `workspace/workspaceReferences.tsx`: `TransactionWorkspace` fetches the six lists once in `WorkspaceReferencesProvider`. The page, `QuickExpenseForm`, `AmountEntryForm` and `RefundForm` read them from it, with their loading and error states. A form used outside the provider throws instead of quietly subscribing again.
  - The classic dialog on a draft's page was mounted while closed, which kept its own subscriptions running. It is now mounted only while open (it goes in R1-20).
  - Test: "fetches each reference list once for the whole workspace, and keeps it fresh" (one subscriber and one GET per list on a draft's page).
- [x] Measure again against the R1-11 baseline. The API is unchanged; what changed is what the UI waits for after a save. Save: 53.9 → 20.4 ms median. Process: 72.1 → 31.8 ms, including a balances refetch, the worst case. See "R1-19" under API timings. Server pagination stays in R3.

Verification (2026-12-06):
- 202 client tests pass after the review fix (199 before it, three full runs in a row). One earlier run, right after a build, had two failures I didn't capture, most likely timeouts under load. Lint (0 errors; 69 warnings, all there before), typecheck, format and build pass.
- Thirteen rules were broken on purpose and the tests caught each one:
  1. the workspace save back to the blanket invalidation;
  2. the list's process back to it;
  3. the saved transaction's own entry not set;
  4. balances not refetched after process;
  5. balances refetched after a draft save;
  6. refundable not refetched after a processed refund;
  7. a saved transaction always put first;
  8. a deleted transaction still cached as found;
  9. accounts with no `staleTime`;
  10. the transaction with no `staleTime`;
  11. the classic dialog always mounted;
  12. a form subscribing to accounts itself again;
  13. a restore that doesn't refetch.
  14. After the review fix, three more: the list fetch not cancelled; the transaction's fetch not cancelled; a cancelled first load never fetched again.

### [x] R1-20 — Parity Verification and Legacy Removal (S)

Plan: Step 9 exit / Step 23. Depends on: R1-13 … R1-19.

Parity gap found and closed first: **deleting a draft** only existed in the classic dialog.
- `workspace/DeleteDraftDialog.tsx` asks first ("Delete draft #N?"). On failure it stays open with the server's reason; the delete call now passes the server's message instead of a generic one.
- It is on a draft's page (**Delete draft**, which returns to the list) and on draft rows in the list (processed rows don't offer it). The list then says "Draft #N deleted."
- List actions without the classic dialogs:
  - Edit is gone (clicking a row opens the draft, R1-18).
  - Refund opens the workspace refund.
  - Processing from the list now shows why it failed instead of failing silently, and its `console.log` is gone.
  - One process runs at a time, and the list says so (review fix). The row being processed reads "Processing…", and a note above the list names it. Every process button is disabled until it finishes, and so is that row's delete. Hovering a disabled button says why. Before, a second click was dropped silently.

- [x] Checklist, run through the real UI in Chrome against a disposable database (28/28 checks; a scratch Playwright script, not committed). Balances were checked against the API after every step. Credit is positive debt (posting matrix).
  - [x] Initial balance: three accounts created in account setup (Debit 1000, Credit 0, Cash 50). Each got one processed starting balance.
  - [x] Quick expense: Save & Process from the workspace; Visa 12.34.
  - [x] Itemized expense: two rows (2 × 4.50 by unit price, 6.00 by line total) saved as a draft. The draft stored both rows and didn't touch the balance. It reopened with its rows, then Save & Process; Debit 970.
  - [x] Income +500 (1470), transfer Debit → Cash 100 (1370 / 150), credit payment Debit → Visa 12.34 (1357.66 / 0).
  - [x] Refund, partial then full: 10 of the itemized expense (1367.66), then "Refund all 20.00" (1387.66). The server then reports 0 left, the refund page says "0.00 of 30.00", and a further refund is refused before sending.
  - [x] Draft edit: an income draft opened from the list by clicking its row, changed 70 → 75, saved as the same draft; balance unchanged.
  - [x] Draft delete: from its page (404 afterwards, list says "Draft #11 deleted.") and from a list row; balances unchanged.
  - [x] Processed view: read-only, no form, no delete, Refund offered.
  - [x] Backup export/restore after the new flows: Settings → Download Backup, then a processed income after the backup, then restore through Settings. Transactions, balances and accounts match the backup exactly. Navigating to the list without reloading doesn't show the post-backup income (R1-19's cache refresh on restore).
  - No uncaught page errors during the run.
- [x] Deleted: `TransactionDialog`, `TransactionItemDialog`, `TransactionRefundDialog`, `transaction-forms/` (Expense, Income, Transfer, Credit payment forms). Also gone because only they used them:
  - `useUpdateTransaction` and `updateTransaction`;
  - the `@mui/lab` dependency;
  - the list's **Add (classic)** button and Edit action;
  - the draft page's **Edit in classic form**.
  - Account setup still uses `useAddTransaction` / `useProcessTransaction` for the starting balance.
  - Modules that were already unused before this task (three dashboard cards, `ButtonProps`) are left alone.

Tests:
- Draft page: "deletes a draft from its page after asking, and goes back to the list" (DELETE sent, cached as not found), "stays on the draft and says why when the delete fails".
- List: "offers delete on drafts only, and no classic edit", "deletes a draft after asking, takes it off the list and says so", "keeps the draft and says why when the delete fails", "sends nothing when the user keeps the draft", "names a draft deleted on its own page", "refunds a processed expense in the workspace", "says why processing from the list failed", "shows which draft is processing and blocks the other process buttons until it finishes" (the first request is held open while two more clicks are tried).
- The R1-17 stale-draft test now changes the draft as another tab would, then refetches.

Verification (2026-12-07):
- 211 client tests pass, three full runs in a row. Lint (0 errors; 61 warnings, 8 fewer with the deleted files), typecheck, format and build pass.
- Two heavy suites get a 20 s test timeout, and the save suite a 5 s async-query timeout: under parallel full runs, a 3 s test and 1 s waits timed out.
- Ten rules were broken on purpose and the tests caught each one:
  1. a delete failure swallowed;
  2. "Keep it" deleting anyway;
  3. Delete offered on processed transactions;
  4. staying on a deleted draft's page;
  5. the list offering delete on processed rows;
  6. the list's refund opening the wrong page;
  7. a list process failure swallowed;
  8. no "deleted" message on the list;
  9. a deleted draft left in the cached list;
  10. the delete hiding the server's reason.
- The review fix was checked the same way, seven breaks, each caught:
  1. other process buttons left enabled;
  2. delete left enabled on the row being processed;
  3. no "Processing…" on the row;
  4. the processing draft never recorded;
  5. the buttons staying disabled after it finishes;
  6. no note naming the draft;
  7. no wrapper around disabled buttons, so their tooltip never shows.

### [x] R1-21 — Release 1 Acceptance (S)

Plan: Step 22 (manual subset). Depends on: R1-20.

- [x] Measure again: a simple expense takes under 20 seconds, and itemized entry opens no nested dialog.
  - [x] Under 20 s: **12 s median** by the user's stopwatch, 2026-12-08 (12, 14 and 11 s). Timed from clicking New Transaction on the list to "Processed · read-only", with the card remembered. The flow is 2 clicks and 5 keystrokes (New Transaction, type the total, Save & Process), and focus starts on Total. The app's share is about 0.55 s, scripted in Chrome. Before the timing, the keystroke-level estimate was about 9–10 s.
  - [x] No nested dialog: entering an expense with 5 item rows opened no dialog, modal or drawer of any kind. Control: the same detector does record the delete-draft confirmation.
- [x] Confirm that an API failure does not discard the form. In every case below, the form kept what was typed and showed the reason above the buttons. Transient failures (the faked ones and the lost response) succeeded when saved again without editing anything. The draft-edit case was saved again with Save & Process instead of Save Draft. The `BACKDATED_TRANSACTION` rejection is not transient: saving it again unchanged would fail the same way, so it was saved again after correcting the date. Balances were checked after each successful save.
  - **Rejected or failed requests wrote nothing.**
    - A real server rule, `BACKDATED_TRANSACTION` (409): date and total kept, the Date field flagged. The transaction count was unchanged after the rejection. After the date was changed to today, the save succeeded.
    - The rest were failures faked in the browser (Playwright routes), so the request never reached the server. They show how the form handles each failure; writing nothing on the server is a given there.
      - A 500 on Save & Process of an itemized expense: total, account and item kept. Transaction count unchanged; the retry added exactly one.
      - The server unreachable on Save Draft of an income: amount and notes kept, with "Couldn't reach the server. Nothing was lost…". The retry added exactly one draft.
      - A 503 while editing a draft: the edited amount kept, the stored draft unchanged.
      - A 500 on a refund: the refund total kept. After the retry, the balance moved by one refund.
  - **The lost response did write, once, and the retry added nothing.** The request did reach the server, which committed the transaction and its balance change; only the answer was dropped. The form was kept. The retry sent the same Idempotency-Key, and the server replayed the stored result instead of posting again. In total: one transaction and one balance change for the two attempts.
- [x] Record the results under "Measurements".

Verification (2026-12-08), Chrome against a disposable database (production client build, the R1-20 harness; not committed). 30/30 checks passed, no page errors:
- Simple expense ×5: median 548 ms from clicking New Transaction to the processed view (499–787 ms). Visa balance correct after all five.
- Expense with one categorised item ×3 (the R1-11 baseline shape): 6 clicks and 18 keystrokes, median 1.5 s of app time. Keystroke-level estimate for a person: about 22–25 s.
- Itemized, 5 rows, one of them a product that is in no catalogue: stored and processed with "Fully itemized". The R1-11 "entry is lost and restarted" case is gone: item rows take free text.
- Backup: export → restore → export is identical for every table (3 accounts, 18 balances, 18 transactions, 9 items, …). Balances are unchanged after the restore. Restoring clears idempotency records by design, so a replay after a restore is treated as a new request.
- Gates: backend 424/424 (`scripts/run-backend-tests.sh`), client 212/212. Lint, typecheck, format and build pass in `app/` and `client/`.

Follow-up found (not a blocker, the form is kept and the Date field flagged): the `BACKDATED_TRANSACTION` message is written for developers: "Transaction date 2026-12-05T00:00:00.000Z is before the latest balance date 2026-12-08T00:00:00.000Z for account [id=1]". It should name the account and the day in plain words.

### Phase 2 Gate / Release 1 Checklist

- [x] A simple expense is entered and processed in under 20 seconds. (R1-21: 12 s median by stopwatch)
- [x] Itemized entry opens no nested item dialog. (R1-21)
- [x] Income, transfer, credit payment and refund all work in the new workspace. (R1-20 parity run; R1-21 again with failures and retries)
- [x] An API failure does not discard the form. (R1-21, six cases)
- [x] The legacy dialogs are removed after parity is verified. (R1-20)
- [x] Backup export and restore round-trip after all Release 1 migrations. (R1-21: identical export after restore)
- [x] All quality gates and backend tests are green. (2026-12-08)

Signed off 2026-12-08.

---

## Post-Sign-off Additions (R1C)

Added 2026-12-25, after the Release 1 sign-off, to be finished before R2A starts. The sign-off above stands; these tasks have their own acceptance.

**Problem.** Several memberships are paid monthly and the same data is re-entered every month. Entry is done in batches, so charge dates are often older than transactions already entered, and posting is rejected as back-dated (POSTING_MATRIX §7).

**Approach.** Due payments become drafts with their real charge dates. Everything else in the batch is saved as a draft too, in any order, and the drafts are then processed oldest first. Nothing is ever posted without the user confirming it.

### [x] R1-22 — Process All Drafts in Date Order (S)

Depends on: R1-17, R1-18. Useful on its own.

- Add **Process all drafts** to the transactions list, shown when at least one draft can be processed.
- It covers every draft dated today or earlier, **including those hidden by the list filters**. Drafts dated in the future are left out and counted in the dialog: posting one would block every earlier transaction on that account.
- Confirm first, since processed transactions can't be edited or deleted. The dialog lists the drafts in processing order with date, description and amount.
- Order: date ascending, then id ascending.
- Process one draft at a time through the existing `POST /api/transactions/:id/process`, with one `Idempotency-Key` per draft. No new batch endpoint: each draft stays atomic on its own.
- **Stop at the first failure.** Continuing could post a later transaction on the same account and make the failed one back-dated. Show how many were processed, which draft failed and why, with a link to it. Drafts already processed stay processed.
- Running it again continues with the remaining drafts. If a response was lost, the retry reuses that draft's key.
- While it runs, show progress and disable the other process and delete actions.
- Rewrite the `BACKDATED_TRANSACTION` message in plain words, naming the account and the day (follow-up from R1-21). Keep the `code` and the 409 status. The message suggests using today's date with the real date in the notes.

Acceptance (client tests in `Transactions.test.tsx`, "process all drafts (R1-22)"):
- [x] Drafts entered out of date order on one account are all processed, and the balance rows are in date order. Tests: "processes hidden drafts oldest first…" (order sent) and, over HTTP, "posts drafts entered out of date order when they are processed oldest first" (`processing.integration.test.ts`).
- [x] Two drafts on the same day are processed in id order. Same client test.
- [x] Drafts hidden by the filters are included; future-dated drafts are not, and the dialog says how many were left out. Same client test.
- [x] When one of three fails, the ones before it stay processed, the ones after it are not attempted, and the page names the failed draft and the reason. Test: "stops at the first failure, names the draft and links to it".
- [x] Retrying after a lost response doesn't apply a balance twice. Tests: "reuses the draft's key after a lost answer…" and, over HTTP, "replays a keyed retry, and rejects an unkeyed repeat or another draft with the key" (`saveAndProcess.integration.test.ts`).
- [x] A double click starts one run. Test: "starts one run on a double click…".
- [x] Over HTTP, a back-dated process returns 409 `BACKDATED_TRANSACTION` with the new message, and balances and `processed` are unchanged. Test: "rejects back-dated processing without writing a balance or marking the transaction".

Decisions:
- The run happens in the confirmation dialog, which can't be closed meanwhile; that is what keeps the other process and delete actions out of reach. Leaving the page (browser Back) stops the run after the draft in flight.
- After any failure the transactions and balances are refetched, since a lost response may have been a success.

Review fixes (2026-12-26):
- [x] **Only what the user confirmed is posted.** `POST /api/transactions/:id/process` takes an optional `expected` draft, which the client always sends. It is compared with the stored draft under its row lock; a difference is a 409 `TRANSACTION_CHANGED` and nothing is written. Contents are compared, so no version column or migration was needed. Tests: "processing the draft the user confirmed (R1-22)" in `retryAndRollback.integration.test.ts`, including an edit that commits while the process request waits (forced overlap).
- [x] **Offline fails at once.** Processing uses `networkMode: "always"`, so it is never paused and never sent later on reconnect. Test: "fails at once when offline…".
- [x] **A lost response is reconciled.** The client asks the server for that transaction. If it was processed, it counts and the run goes on. If the server can't be asked, the page says the draft may have been processed. Tests: "counts a draft whose answer was lost…" and "fails at once when offline…".

- An unprocessed starting balance (account setup failed halfway) is included, although the list never shows it: the account can't be posted to without it.

Verification (2026-12-26, after the review fixes): backend 431/431, client 219/219; lint (0 errors), typecheck, format and build pass in `app/` and `client/`. Eight rules were broken on purpose and the tests caught each one: the double-click guard, stopping at a failure, key reuse, same-day order, leaving out future drafts, the locked dialog, the refetch after a failure, and the back-dating rule. Six more were broken for the review fixes, also all caught, including comparing the draft before taking the lock instead of under it. Not checked in a real browser.

### [x] R1-23 — Recurring Monthly Payments (L)

Depends on: R1-22, R1-07.

**Scope.** Monthly expenses only. No weekly or yearly schedules, no recurring income or transfers, no automatic posting, no background scheduler, no notifications outside the app.

**Data** (one additive migration; take a JSON backup first):
- `RecurringPayment`: name, amount, pay account, day of month (1–31), start month, active; optional store, person, category and notes.
- `RecurringPaymentOccurrence`: recurring payment, month (`YYYY-MM`), status `ADDED` or `SKIPPED`, and the transaction when added. **Unique on (recurring payment, month)**, so a month can't be added twice.
- Deleting a draft removes its occurrence, so the month is due again. Deleting a recurring payment removes its occurrences and keeps its transactions.

**Due rules:**
- A month is due when the payment is active, the month is not before the start month, its charge date is today or earlier, and it has no occurrence. Missed months are all listed, oldest first.
- Day 29–31 falls on the last day of a shorter month.
- Due months are computed on request, not stored. The client sends its local date as "today", because the server may run in UTC.
- Pausing hides the payment's due months. Resuming sets the start month to the current month, so months missed while paused don't come due; the UI says so.

**API** (`app/src/recurring-payment/`):
- List, create, update and delete recurring payments; list due months; skip a month and undo a skip.
- Add as drafts: takes the chosen payments, months and amounts, and creates all drafts and occurrences in **one database transaction**. If any month was already added or skipped, the whole request is a 409 with code `RECURRING_MONTH_RECORDED` and nothing is written. An `Idempotency-Key` is required, so a request whose answer was lost can be repeated safely (F7).
- Drafts go through the normal transaction validation and creation code. They are Expenses with tax 0 and the total equal to the amount.
- With a category, the draft gets one item for the membership (name, quantity 1, full amount), because categories are stored on items. Without a category it gets no items.

**UI:**
- A **Recurring payments** page to add, edit, pause, resume and delete.
- A **Due** panel on the transactions page, hidden when nothing is due. Each row shows name, charge date, account and an editable amount, and can be deselected or skipped. An amount changed here applies to that month only.
- The same **Due** panel on the dashboard, sharing one component and one query with the transactions page. After adding drafts there, it links to the transactions page to process them. This is a requested exception to the "no dashboard expansion" guardrail; nothing else on the dashboard changes.
- **Add as drafts** creates the selected rows and refreshes the list, ready for R1-22.
- A row whose account is inactive can't be added, and says why.
- After a failed or lost response, the panel keeps the edited amounts and reloads what is due.

**Backup:** export and restore both new tables. A backup made before this task still restores, leaving them empty. Update the backup section in `docs/OPERATIONS.md`.

Acceptance (backend: `DueMonths.test.ts`, `recurringPayments.integration.test.ts`, `backupRestore.integration.test.ts`; client: `RecurringPayments.test.tsx`):
- [x] Due rules are unit-tested: missed months, start month, a charge date of today and tomorrow, day 31 in February (leap and non-leap) and in a 30-day month, a year boundary, pause and resume. Tests: `DueMonths.test.ts`.
- [x] Adding three due months creates three drafts with the right dates and amounts, and no balance changes. Test: "creates one draft a month…".
- [x] If one row in the request is invalid, no draft or occurrence is written. Test: "writes nothing when one of the rows can't be added" (seven cases, each with its code).
- [x] Two overlapping requests for the same month create one draft; the other gets 409 `RECURRING_MONTH_RECORDED`. Test: "creates one draft when a second request for the month arrives during the first" (forced overlap).
- [x] Deleting an added draft makes its month due again. A skipped month stays away until the skip is undone. Tests: "makes the month due again when its draft is deleted", "hides a skipped month until the skip is undone"; client: "makes a month due again…", "undoes a skip".
- [x] The dashboard and the transactions page show the same due months, and adding or skipping on one updates the other. Test: "shows the same payments on the dashboard…". Both use one component and one query.
- [x] Editing a recurring payment doesn't change drafts or transactions already created. Test: "leaves created transactions alone when the payment is edited or deleted".
- [x] Backup → restore → backup is identical with both tables filled, and a pre-R1-23 backup restores. Test: "round-trips recurring payments…".
- [x] End to end: a due membership older than a grocery draft on the same account is added, and **Process all drafts** posts both in date order. Test: "posts a due membership before a later purchase already saved as a draft"; also done by script in Chrome.

Decisions:
- Two more refusals, both 409 with nothing written: `RECURRING_NOT_DUE` (paused or rescheduled since it was listed) and `RECURRING_ACCOUNT_INACTIVE`.
- The draft's notes are the payment's name, followed by its notes when it has any, so it can be recognised in the list.
- Deleting a store, person or category clears it on the recurring payment, as it does on transactions. An account with a recurring payment can't be deleted.

Verification (2026-12-26): backend 479/479, client 232/232; lint (0 errors), typecheck, format and build pass in `app/` and `client/`. Nine rules were broken on purpose and the tests caught each one: the payment lock, the single database transaction, the due check, the short-month day, the double-click guard, the inactive account, and three cache refreshes (after a failed add, after any add, after a draft is deleted). Checked in headless Chrome at 1300 px and 390 px against a throwaway database: add a payment, skip and undo, add three drafts from the dashboard, process four drafts, balances in date order, no console errors.

#### Review fixes (2026-12-26)

**F1 — Processing can't overtake drafts being added.** Adding took effect on the server before the list showed the drafts, so a later transaction could be processed first and leave them back-dated. Adding and processing now exclude each other (`client/src/hooks/postingActivity.ts`). The state belongs to the query client, not a page, so moving to another page doesn't lose it, and it holds until the transactions list contains the new drafts. It covers this browser tab only.
- [x] A delayed add holds off batch and single processing, and the new drafts are then processed oldest first. Test: "holds off batch and single processing until the new drafts are listed…".
- [x] The same for a click in the same tick, and for Save & Process in the workspace (Save Draft still works). Tests: "refuses a click on Process in the same tick as the add", "refuses Save & Process with the reason…", "still saves a draft…".
- [x] Processing holds off adding. Tests: "can't add while a transaction is processing…", "can't add at any point of a batch…", "refuses a click on Add in the same tick as a process…".
- [x] A failed add gives the controls back and keeps the amounts. Test: "gives the controls back after a failed add…". When the outcome isn't known, see F5 and F7.
- [x] Navigation doesn't bypass it. Tests: "keeps holding after moving from / and /panel…", "waits for a list that was never loaded…".

**F5 and F7 — Processing stays held off until an add is settled** (second and third review). If the answer to an add was lost, processing was released once the transactions list loaded, or even when it didn't (F5). A loaded list proves nothing while the server is still working on the add: the older drafts can be stored just after (F7).

Adding now needs an `Idempotency-Key`. The client keeps the request and its key, and repeats exactly that when the answer is lost: once at once, then with **Try again**. The server checks the key under the payments' row locks, so a repeat waits for the first attempt, then returns its drafts (200, `Idempotent-Replayed`) or decides itself. After that the list must load too; if it can't, **Refresh transactions** or any later load ends the hold. Both warnings show on the dashboard, the transactions page and in the workspace, and Save Draft still works.

What counts as settled: any answer from the server to the first attempt. For a repeat, any answer except `POSTING_CONFLICT` (a lock wait that ran out) and server errors, because the first attempt may still be running then.
- [x] The first attempt is still running while the list already loads: processing stays held, the drafts are created once, then processed oldest first. Tests: "waits for a first attempt still running on the server, though the list already loads", "stays held when the repeat gives up waiting…"; backend, with forced overlap: "waits for a first attempt still running, and creates its drafts once".
- [x] A repeat returns the same drafts and writes nothing; a refused add doesn't use up its key; the key can't be used for another request. Tests: "answers a repeat with the same drafts…", "lets a repeat succeed after a refusal…", "refuses the key for another request…", "writes nothing when another request takes the key meanwhile", "needs a key".
- [x] The add must be answered and the list loaded, each with its own retry. Test: "holds until both the add is answered and the list is loaded…".
- [x] The workspace refuses Save & Process and can settle it. Tests: "refuses Save & Process while an add is unanswered…", "refuses Save & Process until a refresh succeeds; a saved draft doesn't end it".
- [x] Navigation doesn't bypass it. Test: "still holds after moving to another page and back…".
- [x] Final refusals give the controls back; unknown outcomes don't. Tests: "after …, with the list out of reach" (six cases), "a repeat answered with …" (three cases), "says so when the repeat is refused…".

**F8 — A repeat answers with the original drafts or not at all** (fourth review). The key's record pointed at the first draft only. Deleting that draft deleted the record, so a repeat created it again; the other drafts were looked up by month, so a repeat could return one added later. The record now lists the ids of all the drafts and isn't tied to them (migration `20261226010000_keep_batch_idempotency_results`: one new column, and `transactionId` may be empty). If a draft of the add is gone, a repeat gets 409 `RECURRING_DRAFTS_DELETED` and writes nothing.
- [x] An unchanged batch returns the same ids and writes nothing, also after the payment was changed or deleted. Tests: "answers a repeat with the same drafts and writes nothing", "still answers with the drafts when only the payment was deleted".
- [x] A deleted draft isn't created again, and adding its month with a new key works. Test: "doesn't create the only draft again; a new key does".
- [x] A replacement is never returned as the original. Test: "never answers with a replacement of draft …" (first and second draft).
- [x] Transaction writes keep their behavior: their records still point at one transaction and go with it. Tests: "forgets a keyed draft's key when the draft is deleted", and the existing keyed-write tests, unchanged.
- [x] The page doesn't claim nothing was added. Test: "doesn't claim nothing was added when a draft was deleted meanwhile".

**F2 — Stale selections are refused.** Each due row carries a `revision`, a hash of the settings that shape the draft (name, amount, day, account, store, person, category, notes). Adding sends it back, and the server compares it under the payment's row lock. A difference gives 409 `RECURRING_PAYMENT_CHANGED` and nothing is written; a missing one gives 400. No migration.
- [x] A changed account, day or any other of those settings is refused, with an unchanged row in the same request, and transactions, items, balances, processed flags and occurrences stay the same. Test: "refuses the whole request when the … changed after listing" (eight cases).
- [x] An unchanged payment with another amount is added. Test: "accepts an unchanged payment with another amount…".
- [x] The comparison happens under the lock. Test: "refuses a change that commits while the request waits for the payment's row" (forced overlap).
- [x] Recorded, not due and inactive account keep their codes. Test: "keeps the earlier answers…".
- [x] The panel shows the reason and the new details, and keeps typed amounts. Test: "says so, shows the new details…".

**F3 — Account changes reach the Due panel.** Updating an account now also refetches what is due, and nothing else besides the accounts.
- [x] Deactivated, reactivated and renamed accounts show at once on both pages. Tests: "deactivated, reactivated and renamed accounts show at once on / and /transactions", "also when the change is made on another page".
- [x] Unrelated queries aren't refetched. Test: "refetches only the accounts and what is due".

**F4 — Unstable backend tests.** Not a posting bug. The tests looked up the latest balance by date only, and a starting balance and a posting made in the same millisecond tie, so MySQL could return either. In 300 rounds of the same setup, 136 tied and the date lookup was wrong in exactly those; the application's own rule (highest id) was never wrong. The foreign key errors came after a failed assertion: its transfer still had a balance on the other account when cleanup deleted the first account's transactions.
- [x] `app/tests/support/balances.ts` looks up the latest balance by id and deletes accounts with everything that points at them. The expected amounts are unchanged, and the tests now also check that the balance belongs to the transaction just processed. `processing.integration.test.ts` had the same weakness and got the same fix.
- [x] With ties forced, all the balance tests pass; with the date lookup back, seven fail but cleanup works; with the old cleanup back too, the foreign key errors return.
- [x] Three consecutive full harness runs pass (491/491 each).

Verification: backend 491/491 three times in a row and client 248/248, in a copy without the backup restore fix that was being made at the same time. One client test was added after that. With both together: backend 495/495, client 252/252, and lint (0 errors), typecheck, format and build pass in `app/` and `client/`. Seventeen client changes and five backend changes that each break one protection were all caught by a test. These fixes were not checked in a real browser.

After F5, F6 (below) and F7: backend 533/533 three times in a row, client 269/269, and lint (0 errors), typecheck, format and build pass in both folders. For F7, eighteen client and six backend protections were broken on purpose, and a test caught each one. Not checked in a real browser either.

After F8: backend 538/538 in three runs at the same time, client 270/270, no schema drift after the migrations, and lint (0 errors), typecheck, format and build pass in both folders. Six backend protections and one client protection were broken on purpose, and a test caught each one. Not checked in a real browser either.

Limits:
- Leaving the page during an add loses that panel's typed amounts and its result message; the add itself still completes and is still protected.
- Reloading the browser page forgets an add that isn't settled. If the server is still working on it at that moment, the reloaded list can miss its drafts.
- The panel doesn't show the store, person or category, so after a change to one of those the message points to the Recurring payments page.

Found, not fixed here:
- Restore refused a backup file over 100 KB. Older than this task and fixed separately (see "Restore size and atomicity" in `docs/OPERATIONS.md`).
- **F6: restore accepted an incomplete file** and could erase everything (a file with only `"version": 1`). Older than this task and fixed separately: see "Incomplete backups are refused" in `docs/OPERATIONS.md`. Tests: "incomplete backups (R1-23-F6)" in `backupRestore.integration.test.ts`.
- The dashboard re-renders in a loop until its data has loaded.

### Fix after R1-23 — Deleting an Unused Account

Deleting an account that only had its starting balance failed with `TRANSACTION_PROCESSED`. The dialog sent three requests (delete the balance, the starting transaction, the account), and the second has been refused since processed transactions became immutable. By then the balance was already gone.

`DELETE /api/accounts/:id` now does it all in one database transaction, under the account's row lock. It is the only way a processed transaction is deleted, and only for an account with nothing but its starting balance.
- [x] The account goes with its starting balance; also one left without its balance by the old bug. Tests: "deletes it with its starting balance", "deletes one whose balance an earlier failed delete already removed".
- [x] An account with other transactions is refused (409 `ACCOUNT_IN_USE`) and nothing is deleted; the dialog then deactivates it, as before. Tests: "refuses an account with other transactions…", "waits for a posting on the account and then refuses" (forced overlap), "deactivates an account that has transactions, sending none of its values".
- [x] An account a recurring payment uses is refused (409 `ACCOUNT_HAS_RECURRING_PAYMENTS`) and the dialog says why. Tests: "refuses one a recurring payment uses…", "says why when it can't be deleted, and stays open".
- [x] The starting balance still can't be deleted by itself. Test: "still refuses to delete the starting balance by itself".

Follow-up (2027-01-01), from a review. An account with both transactions and a recurring payment was refused as `ACCOUNT_IN_USE`, so the dialog deactivated it under the payment. And the dialog deactivated by saving the whole account as it had loaded it, undoing edits made since in another tab.
- [x] A recurring payment is the reason given even when the account also has transactions; it stays active and nothing changes. Tests: "refuses one with both transactions and a recurring payment for the payment", "says why when it can't be deleted, and stays open" (no second request).
- [x] The dialog deactivates through `PUT /api/accounts/:id/deactivate`, which changes only the active flag. Tests: "is deactivated by changing only its flag, keeping edits made since", "deactivates an account that has transactions, sending none of its values".
- [x] A recurring payment added between the refusal and the deactivation stops it, and the dialog says so. Tests: "isn't deactivated when a recurring payment was added since the refusal", "waits for a recurring payment being added and then isn't deactivated" (forced overlap), "says when it can't be deactivated because …, and stays open".

Verification: backend 757/757, client 429/429; lint (0 errors), typecheck, format and build pass in `app/` and `client/`. Six rules were broken on purpose and the tests caught each one. Turning the account off in its edit form still works with a recurring payment; the Due panel then says the account is inactive.

---

## Product Catalog (R1D)

Added 2026-12-27 after reviewing the product data. Not part of the Release 1 sign-off, and doesn't block R2A. To be finished before R2B, whose aliases point at variants and categories.

**Found.** The database held only the starter data: 30 categories, 29 products and no variants. Items link to variants, so no product could be picked. There were no duplicates, orphans or loops, but nothing prevents them.

### [x] R1-24 — Import the Catalog and Tidy Up (S)

Done 2026-12-28. `app/prisma/catalog.ts` is the list; `app/prisma/importCatalog.ts` adds it. How to run it: "Product catalog import" in `docs/OPERATIONS.md`.

On the starter data it adds 63 categories and 234 products with variants, and gives the 29 existing products variants. Tidy-up: Dairy is renamed to Dairy & Alternatives, Sugar moves to Baking Supplies, Olive Oil to Oils & Vinegars and Baby Care to Family & Kids, and the unused Other > Miscellaneous is deleted.

Product names are in the French of France, with the Canadian name in parentheses where it differs, e.g. "Myrtilles (Bleuets)" (user's choice, 2026-12-28); category names and variant descriptions stay in English. The starter products are renamed in place, so none is added twice.

- [x] Without `--apply` it only reads; with it, it makes exactly the listed changes, and a second run makes none. Test: "lists the changes without writing, then makes exactly those, once".
- [x] What the user changed stays. Test: "keeps what the user changed".
- [x] Ambiguous names stop it. Test: "stops at a name it can't tell apart".
- [x] A category in use is never deleted (review F1). The import locks the categories before it reads anything, so an item being saved is waited for and seen. Tests: "keeps it, and the reference, when it is used by …" (item, recurring payment, child category), "waits for an item being saved with it, then keeps it" (forced overlap).
- [x] A move that would make a loop stops the import, also without `--apply` (review F2). Tests: "refuses a destination … inside it, and changes nothing", "moves it when the destination is elsewhere…".
- [x] The catalog's own names are compared the way the import compares them, before anything is written (review F3). Test: "compares names without case, accents or outer spaces…".
- [x] A renamed category keeps its id and products; if both names are in use, neither is touched. Test: "renames a category in place, unless both names are in use".
- [x] The catalog review (2026-12-27) is applied. Left out because they overlap with an entry in the list: Baking Paper (Parchment Paper), Frozen Fish Fillets (every fish has a frozen variant), First Aid Supplies as a product (it is a category), Car Wash (Car Maintenance), Childcare Supplies (Baby Care), Accommodation (Travel & Hotels), Charitable Giving (Donations).
- [x] A renamed starter product keeps its id; if both names are in use, neither is touched. Tests: "renames the starter products in place, unless both names are in use", "lists every product that is renamed or moved".
- [x] The final list is approved by the user, French names included (2026-12-28). What to remove is decided after using the app for a while.
- [x] It is run on the real data, after a backup (both by the user). Checked read-only on 2026-12-28: 92 categories without a repeated name, 263 products and 359 variants, as in the catalog; Dairy renamed, Baby Care moved and Miscellaneous gone.

### [x] R1-25 — Deleting Catalog Data Never Changes Past Items (S)

Done 2026-12-28. Before: the category dialog deactivated a category used by two or more items, but deleted it when exactly one item uses it (`categoryTransactions.length > 1` in `CategoryDialog.tsx`). The database then clears the category on that item, also on a processed transaction. The dialogs decide from the loaded transactions list, and the server doesn't check at all, for categories, products or variants.

- [x] The server refuses (409, own code) to delete a category, product or variant that an item uses, and a category that a product or recurring payment uses. Nothing is written. Codes: `CATEGORY_IN_USE`, `PRODUCT_IN_USE`, `VARIANT_IN_USE`. A category in use is refused also when it has subcategories, and those stay as they are (review F1). Tests (`catalogDeletes.integration.test.ts`): "used by … is refused", "… is refused when it has subcategories too, and those stay", "is refused, with all its variants, …".
- [x] The check and the delete are one database transaction, with the row locked. Tests: "the delete of its … waits, then is refused" (forced overlap, all three).
- [x] The dialogs deactivate instead when refused, as the account dialog does. Tests (`CatalogDialogs.test.tsx`): "deactivates a … that is in use, sending none of its values", "says that a … in use couldn't be deactivated, and stays open".
- [x] Deactivating a product takes the variants it has now along in one database transaction, by hand and after a refused delete (review F2). Tests: "a product changes entirely or not at all: …" (forced failure), "a product saved as inactive takes along variants the client didn't know", "deactivates a product by hand in one request".
- [x] Deactivating changes only active flags, never values another tab has saved since (review F3): `PUT /api/{categories,products,variants}/:id/deactivate`, without a body. Tests: "a category changes only its flag and its subcategories'", "a product changes only its flag and those of the variants it has now", "a variant changes only its flag".
- [x] A write that waits too long for another transaction answers 409 `POSTING_CONFLICT`, not 500, for every path through `runPosting`. Test: the forced failure above.
- [x] The category, product and variant dialogs show why a save failed and keep the form. A variant without a description says so instead of ignoring the button, and can still be deleted. Tests: "says that a … couldn't be saved, and keeps the form", "says what a variant is missing…", "deletes a variant that has no description".
- [x] A size the product already has is refused (409 `VARIANT_EXISTS`) instead of failing with a 500, so the dialog can say why. Test: "can't repeat a size the product has…".

Changed on the way: deleting a product no item uses now deletes it with its variants; before, any variant meant it was only deactivated. Policy for a category with subcategories: deleting it deactivates it and its direct subcategories, whether it is unused (the server does it) or in use (refused, then the dialog deactivates it). Unticking Active in the edit dialog still changes that category only.

Not covered: brands, stores and people have the same problem; see R1-29.

### [x] R1-26 — Exact Sizes (S)

Done 2026-12-28. Before, sizes were L, Kg, Piece or Pack, rounded to two decimals, so a 355 mL can (0.355 L) was stored as 0.36 L.

- [x] g and mL can be used, in the server's and the client's list of units, and in the catalog import. Tests: "stores … exactly, added or edited…" (`variantSizes.integration.test.ts`), "offers … as a unit and saves the size as typed" (`CatalogDialogs.test.tsx`), "lets the catalog import use the same units".
- [x] A size with more than two decimals, or not above zero, is refused with the field named, not rounded. Also one too large to store, and an unknown unit (was a 500). Tests: "refuses … and writes nothing", "shows why the server refuses a size, and keeps it as typed".
- [x] The size is checked as submitted, before anything converts it (review F1): true, lists, objects and texts like "0x10" are refused, and a long text can't lose its last digits. Tests: "refuses true…" to "refuses a text just above the limit…", on create and update. A JSON number with more digits than a number can hold is already shortened when the request is read; the app never sends one.
- [x] The variant dialog sends the size as the text typed, so no digit is lost before the server's check (review F3). What isn't a number above zero is refused in the dialog; either way the reason shows and the typed size stays. A comma works as the decimal mark, like in the amount fields. Tests, for adding and editing: "sends … with every digit typed", "refuses …, says why and keeps it", "shows why the server refuses a size, and keeps it as typed".
- [x] The catalog import uses the same check, including the largest size (review F2). Test: "refuses in the catalog import what the server refuses".
- [x] Existing variants don't change: no migration, nothing is converted. Tests: "… leaves the others alone", "keeps a size stored earlier when only its description changes".

Not covered: 0.5 Kg and 500 g count as different sizes, so a product can have both.

### [x] R1-27 — No Duplicate Names or Category Loops (S)

Done 2026-12-29. The rules are in `app/src/utilities/catalogNames.ts`, shared with the catalog import. No migration: a unique index would stop a database that already has duplicates from starting. Tests are in `catalogNames.integration.test.ts` unless another file is named.

- [x] A category or product name that already exists is refused (409 `CATEGORY_EXISTS`, `PRODUCT_EXISTS`), ignoring case, accents and outer spaces, on create and rename. An inactive one counts too, and the message says it is inactive. Names are saved without outer spaces, and a blank one is refused (400). Tests: "is refused when it exists…", "is refused when an inactive one has it…", "is refused when it is …"; in the dialogs, "shows why a … is refused" (`CatalogDialogs.test.tsx`).
- [x] A category can't be its own parent, or the child of one of its descendants (409 `CATEGORY_LOOP`). Tests: "can't be itself", "can't be its child", "can't be a category further down".
- [x] A new category's parent must already exist (review F1): MySQL accepts one whose parent is the id it is about to get. A parent that doesn't exist, or is being deleted, is refused on create and update (400, field `parentCategoryId`; was a 500). Tests: "refuses a first category whose parent is the id it would get" (`emptyCatalog.integration.test.ts`), "can't be …, which doesn't exist", "can't be one being deleted: added / moved", "is saved with a new category when it exists".
- [x] Two requests at the same time can't create a duplicate, or a loop: they take turns, by locking the first category. Forced overlap tests: "can't be taken twice at the same time: added / renamed", "can't add the same first category twice at the same time" (`emptyCatalog.integration.test.ts`, in a database of its own with no categories; review F2), "can't form a loop with one moved at the same time".
- [x] A database that already has duplicates still starts; they are reported in the server log at each start, not merged. Test: "starts with names that are already repeated, reports them and keeps them". One that is already repeated, or in a loop, can still be edited, deactivated or fixed: "that was repeated before the rule…", "that was in a loop before the rule…".

Not covered: restoring a backup keeps the names it has, duplicates included; they are reported at the next start. "œ" and "oe" count as different.

### [x] R1-28 — Clear Category Picker (S)

Done 2026-12-29. `CategoryPicker` is shared by transaction items, products and recurring payments. Tests are in `CategoryPicker.test.tsx` and run in each of the three forms. Before, the picker listed parents and subcategories together, alphabetically. Using both Groceries and Dairy splits the spending, and the dashboard counts them separately.

- [x] The picker groups subcategories under their parent. A parent can still be chosen, shown as "general" ("Groceries (general)") and first in its group. Tests: "groups the active categories, each parent first as general", "can choose a parent".
- [x] Items already saved with a parent keep it, also when it was deactivated since (review F1): it shows as "(inactive)" until the user clears or replaces it, and can't be chosen again or copied to another item. A draft saved before the category list has loaded keeps it too. Tests: "keeps a parent saved earlier", "keeps a … that was deactivated since, and says so", "can replace an inactive one, which isn't offered again", "clears the inactive category of … only when asked to", "keeps its category when the draft is saved before the list has loaded", "doesn't pass an inactive category on to a copy, but keeps its own".
- [x] Parents with the same name, from before R1-27, are separate groups (review F2): groups go by id, and repeated names show it ("Transport (#11)"). Tests: "keeps two parents with the same name apart, and saves the right one", "tell apart categories with the same name, in any case".
- [x] Adding up by parent on the dashboard stays in F1 (reporting): the dashboard is unchanged.

Not covered: the category filter on the products page and the parent picker in the category dialog are still plain lists. Drafts keeping other things deactivated since: see R1-31.

### [x] R1-29 — Deleting Brands, Stores and People Never Changes Past Transactions (S)

Done 2026-12-29. The same loss R1-25 fixed for the catalog. The database clears a deleted brand on items, and a deleted store or person on transactions and recurring payments. Before, the server didn't check, and the dialogs decided from the loaded transactions: brands and stores were deleted when used exactly once, and nobody looked at recurring payments. Deleting a brand used twice or more did nothing at all, because the dialog saved it with its active flag unchanged. Server tests are in `referenceDeletes.integration.test.ts`, dialog tests in `ReferenceDialogs.test.tsx`.

- [x] The server refuses (409 `BRAND_IN_USE`, `STORE_IN_USE`, `PERSON_IN_USE`) to delete a brand that an item uses, or a store or person that a transaction or recurring payment uses. Nothing is written. Tests, for each use, drafts included: "can't be deleted, and nothing changes"; "is deleted when nothing uses it, and nothing else changes".
- [x] The check and the delete are one database transaction, with the row locked. Forced overlap test for each use: "can't be deleted while that is being saved: the delete waits, then is refused".
- [x] When refused, the dialogs deactivate instead, through an endpoint that changes only the active flag (`PUT /api/<kind>s/:id/deactivate`), as in R1-25. Tests: "is deactivated by changing only its flag", "deactivates what is in use, sending none of its values".
- [x] The three dialogs show why a save failed and keep the form. A name that already exists (brands and stores are unique) says so (409 `BRAND_EXISTS`, `STORE_EXISTS`) instead of failing with a 500. Tests: "can't be taken twice", "says why it couldn't be saved and keeps the form", "shows that a … name is taken, and keeps the form".

Changed on the way: a blank name is refused (400) and names are saved without outer spaces, as in R1-27. Two people may still have the same name.

### [x] R1-30 — New Entries Respect the Active Switch (XS)

Done 2026-12-29. Found in the R1-29 review. The Add dialogs for brands, stores, people, categories, products and variants send the Active switch, but the server always stored a new entry as active. Accounts already stored it as sent. Tests are in `createActive.integration.test.ts` and run for all six.

- [x] The submitted value is stored; left out, the entry is active. Test: "with active … stores …".
- [x] A value that isn't true or false is refused (400, field `active`) and nothing is written. Test: "refuses active … and writes nothing".

### [x] R1-31 — Drafts Keep What Was Deactivated Since (S)

Done 2026-12-29. Follow-up of R1-28 and R1-29. The workspace treated an account, store, person, variant or brand that was deactivated since, or whose list hadn't loaded, as unset. Saving the draft again cleared the store, person, variant or brand without a word, and asked for a new account. Client only: the server doesn't refuse inactive ones. Refunds copy them from the original expense and weren't affected. Tests are in `InactiveReferences.test.tsx`.

- [x] An expense, income, transfer or credit payment draft keeps them, shown as "(inactive)", until the user clears or replaces them. A variant of a deactivated product counts as inactive too. Tests: "keeps what was deactivated since, and says so", "drops them when the user clears them", "keeps an inactive account".
- [x] Inactive ones can't be chosen again, for another item, or copied to one. Tests: "offers no other inactive one, and not the kept one again once it is replaced", "doesn't pass an inactive variant or brand on to a copy, but keeps its own".
- [x] They are kept when the draft is saved before their lists have loaded, or when a list failed. Tests: "keeps everything when it is saved before the lists have loaded", "keeps what is in a list that failed to load", "keeps its accounts when it is saved before they have loaded".
- [x] A new expense still ignores a remembered account or person that is inactive (R1-14). Test: "starts a new expense without a remembered account or person that is inactive".

---

## Daily-Use Improvements (R1E)

From the user's notes after using the app, agreed 2027-01-01. Done before R2A. R1-35 to R1-38 change the database: each needs a JSON backup of the real data first, an additive migration, and the user's go-ahead before it runs on the real database.

### [x] R1-32 — Ids Out of the Way (S)

Done 2027-01-01. Ids were shown in the account and person dialogs, in the parent category list and in every table except recurring payments. They are rarely needed. Tests are in `showIds.test.tsx`.

- [x] The add, edit and delete forms have no id field. The parent category list adds one only to names that several categories have, as the category picker does. Tests: "have no id field", "list parent categories by name, with the id only when several have that name".
- [x] Tables hide ids, including variants and the original of a refund. A **Show ids** checkbox next to the page controls shows them. Tests: "shows ids only while the box is checked, with every cell under its heading" (all seven tables), "does the same for variants", "does the same for the expense a refund is of".
- [x] The choice is off at first, applies to all tables, and is remembered in this browser. It still works, until the page is reloaded, when the browser blocks storage. Tests: "applies to the other tables, and is remembered", "is read from storage when the page opens", "still works when storage is blocked".

Messages and page titles still name a transaction by its id, e.g. "Transaction #12 was not processed".

### [ ] R1-33 — The Menu Highlights the Current Page (XS)

The highlight starts on Dashboard and changes only when a menu item is clicked, so a refresh, the Back button or a link elsewhere leaves it wrong.

- [ ] The highlight follows the address, also after a refresh, Back, and links outside the menu.
- [ ] Pages under another one highlight it: `/transactions/new` and `/transactions/12` highlight Transactions.

### [ ] R1-34 — Sortable Tables, and the Recurring Payments Table Like the Others (M)

No table can be sorted, and the recurring payments table has no search, filters or pages.

- [ ] Every table sorts by clicking a column header, both ways. Transactions keep the server's order until a header is clicked.
- [ ] Sorting covers all rows, not just the page shown, and works with the filters.
- [ ] The recurring payments table looks like the others, with search, status and account filters, and pages. Pause, resume and undoing a skip still work.

### [ ] R1-35 — Tax on Recurring Payments (M, migration)

The price entered includes tax, but the draft gets tax 0 and one item for the full price. Filling in the tax then means correcting the item too.

Decision: the user enters the tax amount that is in the total, not a rate, so it works for purchases in any country.

- [ ] A recurring payment has an optional tax amount, less than its total. Existing ones get none.
- [ ] The draft gets that tax, and its subtotal and item are the total less the tax.
- [ ] The Due panel shows the tax. Changing the amount for one month scales the tax with it, to the cent, and the user can correct it before adding.
- [ ] Payments and months recorded before the migration are unchanged, and a backup made before it still restores.

### [ ] R1-36 — Tax and Deductions on Income (M, migration)

Payroll needs the net pay, the tax withheld and other deductions. Income stores only one amount.

- [ ] An income can have tax withheld and other deductions, both optional. The form shows the gross as the sum of the three.
- [ ] Only the net amount changes the balance. Other transaction types can't have them.
- [ ] Existing income is unchanged, with both blank, and a backup made before the migration still restores.
- [ ] `docs/POSTING_MATRIX.md` covers them. Not included: dashboard totals or charts for them.

### [ ] R1-37 — Payroll, Monthly and Twice a Month (L, migration)

Depends on: R1-36. Changes the scope of R1-23, which left out recurring income and other schedules.

- [ ] A recurring entry is an expense or an income. An income has a deposit account, net amount, tax withheld and other deductions, and no store, person, category or items.
- [ ] It comes due monthly, or twice a month on two days; days 29–31 fall on the last day of a shorter month, and the two days can't fall on the same date.
- [ ] Income comes due in the same Due panel, with its amounts editable for that pay, and can be skipped, paused and added as a draft like a payment.
- [ ] A pay date can't be added twice, also by overlapping requests.
- [ ] Existing payments become monthly expenses; their added and skipped months are unchanged, and a backup made before the migration still restores.

Not included: every two weeks (to be confirmed against the user's pay stub: 26 pays a year instead of 24) and moving a pay date that falls on a weekend or holiday.

### [ ] R1-38 — Investing Accounts (L, migration)

Added 2027-01-01. After R1-37, which adds the recurring income this must also cover.

An investment's value changes without a transaction. Recorded today in a Saving account, a gain counts as income and a loss has no clean entry.

Decisions:

- An Investing account's balance is the net money put in, posted like any other account's. What it is worth is entered by hand, e.g. from a statement, and stored apart from transactions, so a late value can be added and a wrong one corrected. Entering a value never posts anything.
- Worth now = the latest value, plus the money put in and minus the money taken out on later dates. A value includes everything moved on its own date. Without a value, it is the balance.
- Gain or loss = worth now less the balance. It counts from the starting balance: the amount originally put in gives the lifetime gain, today's value starts it at zero. Dividends and fees inside the account are part of its value and are not entered.

Criteria:

- [ ] An account can be of type Investing. It accepts a starting balance, transfers in and out, and income (e.g. an employer match). Expenses and credit payments from it are refused, also as a recurring payment. The forms offer it only where it is accepted.
- [ ] A Saving, Debit or Cash account can become Investing if all its transactions, drafts and recurring payments are ones Investing accepts; otherwise the change is refused with the reason. An account with recorded values can't change to another type.
- [ ] Values can be added, corrected and deleted for an Investing account: one per account and date, zero or more, not in the future and not before the starting balance. Anything else is refused with a `code` and `field`.
- [ ] A value dated before the last processed transaction is accepted, and no balance or transaction changes when values are added, corrected or deleted.
- [ ] The accounts page shows put in, worth now with the date of the latest value, and gain or loss. Example: 5,000 put in and a value of 5,400 show a gain of 400; a transfer in of 500 on a later date shows 5,500, 5,900 and still 400. Withdrawing more than was put in also shows the right gain.
- [ ] The dashboard has an Investing total, and that total, its previous month and the net worth use what the accounts were worth. Gains and losses count as neither income nor spending.
- [ ] Deleting an unused account deletes its values too. Values are in the backup, round trip unchanged, and a backup made before the migration still restores.
- [ ] `docs/POSTING_MATRIX.md` covers the account type. Existing accounts are unchanged.

Not included: holdings, units, prices, buys and sells, cost basis, price feeds, value charts, recurring transfers and savings goals. Savings need nothing new: a Saving account, with transfers in and out and interest as income.

### [x] R1-39 — The Dashboard Shows the Right Balances and Days (S)

Done 2027-01-01. Found on the first day of use: the dashboard showed a December total, and current balances that left out that day's entries. Stored balances were right. Client only. Tests are in `dashboardDates.test.tsx` unless named.

Cause: entries are dated midnight UTC of their day, which is the evening before in Montreal, and the dashboard read them in local time. Starting balances were stored with the time of day, so they looked newer than entries of the same day.

- [x] Current totals and the net worth use the last posted balance (highest id), as the accounts page does. Tests: "shows the last posted balance, and nothing for the month before the first entry", "counts the last posted balances in the net worth".
- [x] The dashboard counts an entry on the day that was entered: in the previous month's totals, filters, daily figures and weekdays. Tests: "shows last month's closing balance, its last day included", "counts a day's own entries when filtered to that day", "puts each entry on its own day", "puts each entry on its own weekday".
- [x] A starting balance is dated by the user's calendar day. One created in the evening got the next day's date, so entries of that day would be refused as `BACKDATED_TRANSACTION`. Test: "dates the starting balance by the user's day" (`AccountDialog.test.tsx`).
- [x] Client tests run in a time zone behind UTC wherever they run (`client/jest.globalSetup.js`); setting it inside a test file has no effect. Each fix was undone in turn and its tests failed.

Checked with a temporary build on the real data, read-only: debit 2,746.71, credit 10,634.68, net worth -7,887.97, December 0.

Not changed: an account with no entries in the previous month shows 0 for it, not its balance at the time. The weekday and hour heatmap has no hours to show, as entries have no time; they all fall at 00 (R1-40).

### [ ] R1-40 — Spending Heatmap by Month and Weekday (S)

Added 2027-01-01. The dashboard's Weekday × Hour heatmap can't work: entries have a date but no time, so all spending falls in one hour. It becomes Month × Weekday, which shows the busy weekdays and how they change over the year. Client only.

- [ ] The heatmap has one row per month, oldest at the top and labelled with its year (e.g. Jan 2027), and one column per weekday, Monday to Sunday. Its title says so.
- [ ] Each cell is the total of the expenses dated on that weekday in that month, as in the Weekday Spend chart. The same month of two years is two rows.
- [ ] An entry counts on the day that was entered (`storedDay`): one dated January 1 is in January, not December.
- [ ] It follows the dashboard's date filter. Without one it shows the 12 months ending with the latest expense, or fewer if there is less history. A month without spending between two others is a row of zeros.
- [ ] Without expenses in the period, it says so instead of showing an empty chart.
- [ ] The weekday and hour code is removed.

Not included: averages per day, and types other than expenses.

---

## Dependency Overview

    R1-01 ─┬─ R1-02 ─┬─ R1-03 ─┬─ R1-06 ─┬─ R1-07 ─┐
           │         │  R1-04 ─┘         ├─ R1-08  │
           │         └─ R1-05 ───────────┴─ R1-09 ─┤
           │                                       ├─ R1-09-A ─► R1-10 ─► Phase 1 gate
           │                                       │
    R1-11, R1-12 (parallel with Phase 1)           │
           R1-12 ─ R1-13 ─ R1-14                   │
                 ├ R1-15 (needs R1-03)             │
                 ├ R1-16 (needs R1-08)             │
                 └ R1-17 (needs R1-07, R1-09) ◄────┘
                       R1-18, R1-19 ─► R1-20 ─► R1-21 ─► Release 1

    After sign-off: R1-22 ─► R1-23 ─► R2A ─► R2B
    Before R2B:     R1-24 to R1-31 (independent of each other)
    Before R2A:     R1-32 to R1-35 (independent of each other), R1-36 ─► R1-37 ─► R1-38
                    R1-39, R1-40 (independent)

## Out of Scope for Release 1

Receipt upload and extraction (Release 2), server pagination (R3 unless measured), authentication and households, audit events and reversal workflows (F5), dashboard changes (except the Investing total and net worth in R1-38, and the heatmap in R1-40), persisted itemization status (unless derivation proves insufficient), and beneficiary-per-item fields.

## Measurements

| Metric | Baseline (R1-11, 2026-12-05) | Release 1 (R1-21) | Target |
|---|---|---|---|
| Simple expense, open → processed | ~30 s (one item that already exists; an item is required, see below) | No item needed: 2 clicks + 5 keystrokes; app time 0.55 s median; **12 s median by stopwatch** (12, 14, 11 s; the estimate was ~9–10 s) | < 20 s |
| Expense with one categorised item | (the baseline above) | 6 clicks + 18 keystrokes; app time 1.5 s median; estimated ~22–25 s | — |
| Expense with a product that doesn't exist yet | Entry is lost and restarted from scratch after creating the product | No restart: item rows take free text; no dialog opens | No restart |
| Itemized expense | Up to 5–7 min for ~20 items (5 items not timed separately) | 5 rows inline on one page, no dialog; not timed by hand | — |
| Transaction list load | 21.6 ms median, 43.9 ms p95 (104 transactions, 56.5 KiB) | 22.5 ms median, 44.6 ms p95 (same data) | — |
| Create / process mutation | Create 18.9 ms (1 item) / 20.0 ms (5 items) median; process 26.2 ms median, 44.3 ms p95 | Create 19.4 / 22.4 ms; process 26.9 ms median, 50.8 ms p95 | — |
| UI save / process incl. refetch | Save + list refetch 54.8 ms; process + list and balances refetch 70.4 ms (medians) | Save, no refetch 19.4 ms; process + balances refetch 33.3 ms (medians) | — |

Estimates use the keystroke-level model: 1.2 s to point and click, 0.28 s a keystroke, 1.35 s to think before each field, 0.4 s to move between mouse and keyboard. They are not timings; the 20 s target is checked with a stopwatch.

### Entry with the current dialogs

Entry times are the user's reported times from daily use. If R1-21 uses a stopwatch, it should also re-time the old flow, or compare against these as estimates. The flow, from the code:

- **An expense needs at least one item.** Subtotal is a read-only label summed from the item rows (`ExpenseForm.tsx`), so an expense without items has subtotal 0 and the backend rejects it. R1-13 removes this.
- **Minimum interactions for a one-item expense: about 11 across two dialogs and the list.**
  - Add (1), pay account (2), Add Item (1), product (2), unit price (1), item confirm (1), save (1);
  - then find the row in the list and click Process (1);
  - plus quantity, variant, store, person or tax when they're needed.
  - Each further item reopens the item dialog: about 6 more interactions.
- **Missing product or variant restarts the entry.** The item dialog can only pick existing categories, products and variants. Leaving to create one (Cancel, clicking outside the modal, or opening Products) clears the whole transaction form (`TransactionDialog.emptyForm`). R1-15 has to allow creating these inline or keep the draft.

### API timings

Run `scripts/measure-api-timings.sh` from the repo root (needs Docker; about 2 minutes). It builds the test image and starts a disposable MySQL. It then loads the seed SQL after creating accounts 1–3, starts the API from `dist/`, and times each call over HTTP: 30 runs after 3 warm-up calls. It never touches a retained database. Three runs on 2026-12-05 agreed within a few ms; the table above uses the last one.

| Call | Median | p95 | Max |
|---|---|---|---|
| GET /api/transactions (list load) | 21.6 | 43.9 | 68.1 |
| GET /api/balances | 3.5 | 5.0 | 5.3 |
| POST /api/transactions (draft, 1 item) | 18.9 | 28.8 | 44.6 |
| POST /api/transactions (draft, 5 items) | 20.0 | 36.1 | 38.0 |
| POST /api/transactions/:id/process | 26.2 | 44.3 | 51.5 |
| Create draft + list refetch (UI save) | 54.8 | 101.5 | 111.0 |
| Process + list and balances refetch (UI process) | 70.4 | 105.6 | 106.7 |

Times in ms. The API is not the bottleneck: a full save or process round trip is about 0.1 s of the ~30 s entry.

**R1-19 (2026-12-06), same script and data volume.** The script now times both the R1-11 flows and the R1-19 ones:

| Call | Median | p95 | Max |
|---|---|---|---|
| GET /api/transactions (list load) | 20.3 | 47.9 | 54.0 |
| GET /api/balances | 3.5 | 5.1 | 5.5 |
| POST /api/transactions (draft, 1 item) | 16.7 | 28.3 | 32.3 |
| POST /api/transactions (draft, 5 items) | 18.6 | 93.3 | 126.7 |
| POST /api/transactions/:id/process | 30.6 | 62.0 | 66.3 |
| Create draft + list refetch (UI save, R1-11) | 53.9 | 110.2 | 110.5 |
| Process + list and balances refetch (UI process, R1-11) | 72.1 | 132.3 | 134.0 |
| Create draft, no refetch (UI save, R1-19) | 20.4 | 41.7 | 44.7 |
| Process + balances refetch (UI process, R1-19) | 31.8 | 44.2 | 46.4 |

A save no longer waits for the list: about 2.6× faster at the median. Processing refetches only balances, and only where they are shown. The API numbers match R1-11 within noise. One p95 is higher (5-item draft, 93 ms), with no change on the server; it is a single 30-run sample. Nothing here calls for server pagination before R3.

**R1-21 (2026-12-08), same script and data volume** (104 transactions, 191 items, 56.5 KiB list):

| Call | Median | p95 | Max |
|---|---|---|---|
| GET /api/transactions (list load) | 22.5 | 44.6 | 61.6 |
| GET /api/balances | 4.0 | 5.9 | 10.3 |
| POST /api/transactions (draft, 1 item) | 19.4 | 30.4 | 33.1 |
| POST /api/transactions (draft, 5 items) | 22.4 | 35.7 | 59.5 |
| POST /api/transactions/:id/process | 26.9 | 50.8 | 64.6 |
| Create draft + list refetch (UI save, R1-11) | 56.4 | 129.7 | 132.2 |
| Process + list and balances refetch (UI process, R1-11) | 70.6 | 101.3 | 120.1 |
| Create draft, no refetch (UI save, R1-19) | 19.4 | 34.9 | 37.9 |
| Process + balances refetch (UI process, R1-19) | 33.3 | 70.0 | 80.2 |

Within noise of R1-11 and R1-19. The UI flows Release 1 uses (the R1-19 rows) stay about 2–3× faster than the R1-11 ones.
