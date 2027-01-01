# Persofi Roadmap

> Revised: 2026-09-28
> Product scope: personal, single-user, local-first finance application.

## Direction

The roadmap is ordered by necessity rather than by architectural completeness.

1. Protect financial correctness.
2. Make manual entry fast enough for daily use.
3. Add human-reviewed receipt extraction.
4. Learn mappings and remove repeated corrections.
5. Optimize only the bottlenecks demonstrated by use.
6. Activate security, local OCR, or remote operations only when their trigger exists.

The detailed tasks and acceptance criteria are in [EXECUTION_PLAN.md](EXECUTION_PLAN.md). Product priorities and deferred capabilities are in [FUTURE_ENHANCEMENTS.md](FUTURE_ENHANCEMENTS.md).

## Current Position

| Stage | Status | Outcome |
|---|---|---|
| M0 - Repository stabilization | Complete | Recoverable baseline, migrations, test harness, quality gates, environment contract, shared Prisma client |
| R1A - Financial guardrails | Complete (gate signed off 2026-12-04) | Deterministic, atomic, retry-safe transaction processing |
| R1B - Manual entry rescue | Complete (gate signed off 2026-12-08; simple expense 12 s median) | Quick expense entry, optional inline items, Save Draft, Save & Process |
| R1C - Recurring payments (post-sign-off addition) | Complete (2026-12-26) | Process all drafts in date order; monthly memberships come due and are added as drafts |
| R1D - Product catalog (post-sign-off addition) | Complete (2026-12-29) | A complete catalog that can be used on items, exact sizes, no duplicates, no silent loss |
| R1E - Daily-use improvements (post-sign-off addition) | In progress | Ids hidden, sortable tables, tax on recurring payments, payroll, investing accounts |
| R2A - Receipt foundation | Next, after R1E | Hosted extraction into strict, editable drafts |
| R2B - Receipt trust and learning | Planned | Reconciliation, duplicate detection, aliases, atomic confirmation |
| R3 - Measured optimization | Planned | Pagination, latest balances, and cache work justified by measurements |
| F1-F5 - Triggered future tracks | Deferred | Reporting, local OCR, shared access, remote operations, advanced audit |

## Release 1 - Trustworthy Manual Entry

Goal: make Persofi useful again without requiring AI.

### R1A - Financial Guardrails

- Approve a posting matrix for every transaction type.
- Centralize decimal-safe signed balance effects.
- Make create, item replacement, process, and create-and-process atomic.
- Make retries idempotent.
- Prevent editing or deleting processed transactions.
- Enforce remaining refundable amount.
- Cover all rules and rollback paths with integration tests.

Release gate:

- A failed operation leaves no partial transaction, item, or balance state.
- Repeating the same process request cannot apply balances twice.
- Every supported transaction type passes deterministic posting tests.

### R1B - Manual Entry Rescue

- Add a dedicated responsive transaction workspace.
- Require only date, account, and total for a quick expense.
- Keep store, person, tax, category, notes, and itemization optional.
- Replace item dialogs with inline rows.
- Show allocated and unallocated amounts.
- Remember common defaults and rank recent choices.
- Add Save Draft and atomic Save & Process.
- Preserve entered data after recoverable errors.
- Fix newest-first ordering and expose drafts clearly.
- Apply narrow query caching improvements.

Release gate:

- A simple expense can be entered and processed in under 20 seconds.
- Detailed entry opens no nested item modal.
- Income, transfer, credit payment, and refund remain functional.
- The legacy form is removed only after parity is verified.

### R1D - Product Catalog

Small fixes found when the product data was reviewed (2026-12-27). They don't block R2A, but must be done before R2B: receipt aliases point at variants and categories, so the catalog has to be usable and unambiguous by then. Tasks: R1-24 to R1-31 in [TASKS_RELEASE_1.md](tasks/TASKS_RELEASE_1.md).

- Import the missing categories, products and variants, and tidy up the starter data.
- Keep a category, product or variant from being lost on past items when it is deleted.
- The same for brands, stores and people on past transactions and recurring payments.
- Store sizes exactly, with grams and millilitres.
- Refuse duplicate names and category loops.
- Show in the category picker which parent each category belongs to.

Release gate:

- Common products can be picked on an item.
- Deleting catalog data, brands, stores or people never changes a stored transaction.

### R1E - Daily-Use Improvements

From the user's notes after using the app (2027-01-01). Tasks: R1-32 to R1-40 in [TASKS_RELEASE_1.md](tasks/TASKS_RELEASE_1.md).

- Hide ids unless asked for, and highlight the current page in the menu.
- Sort every table, and give recurring payments the same filters and pages.
- Keep the tax of a recurring payment.
- Record tax and deductions on income, and add payroll, monthly or twice a month.
- Add investing accounts: what was put in, what they are worth, and the gain or loss.
- Show spending by month and weekday, in place of weekday and hour.

Release gate:

- A recurring payment with tax, and a pay with deductions, become drafts that need no correction.
- Data and backups from before each migration are unchanged.

## Release 2 - Receipt-Assisted Entry

Goal: turn a receipt into a trustworthy draft that is faster to review than entering manually.

### R2A - Receipt Foundation

- Build a representative receipt evaluation set.
- Define and runtime-validate a strict extraction schema.
- Add ReceiptImport, StoreAlias, and ProductAlias persistence.
- Introduce a provider-independent extraction interface.
- Implement one hosted multimodal provider.
- Validate receipt type, signature, size, dimensions, and page count.
- Hash and store uploads temporarily using private random names.
- Add upload, status, abandon, and retry endpoints.
- Build side-by-side desktop and mobile review.

Release gate:

- A supported receipt produces an editable draft.
- Invalid extraction output is rejected.
- Failure can be retried or completed manually.
- Extraction cannot create transactions or alter balances.

### R2B - Trust, Confirmation, and Learning

- Reconcile item arithmetic and receipt totals deterministically.
- Show coverage, unallocated amounts, and required mismatches.
- Detect exact and likely duplicates.
- Match stores and products using confirmed aliases first.
- Allow quick entity creation or unresolved raw descriptions.
- Confirm the reviewed draft through the normal atomic posting path.
- Learn aliases only from confirmed choices.
- Delete confirmed images by default.
- Add receipt metadata and aliases to backup and restore.

Release gate:

- Required amount mismatches are visible before confirmation.
- Familiar receipt labels reuse confirmed mappings.
- A typical receipt is reviewed and confirmed in under 60 seconds.
- Backup and restore preserve mappings and receipt metadata.

## Release 3 - Measured Optimization

Goal: address observed delays without designing for hypothetical scale.

Candidate work:

- Recent-first server pagination and transaction filters.
- Latest-balance-per-account endpoint.
- Separate current-balance and history queries.
- Query-plan-driven indexes.
- Draft persistence across accidental navigation.
- Receipt cleanup and retry controls.
- CSV transaction export.

Promotion rule:

A candidate enters active work only when timing, query volume, failure frequency, or repeated user friction demonstrates the need.

## Critical Path

    M0 complete
       |
       v
    Posting matrix
       |
       v
    Decimal-safe effect calculator
       |
       v
    Atomic and retry-safe processing
       |
       v
    Quick manual entry and inline items
       |
       v
    Manual Release 1
       |
       v
    Strict receipt draft and hosted provider
       |
       v
    Review, reconciliation, duplicates, aliases
       |
       v
    Receipt Release 2
       |
       v
    Measured optimization

Receipt dataset preparation and extraction-contract design may proceed while manual UX is built. Receipt confirmation cannot ship before atomic processing is complete.

## Future Tracks

### F1 - Reporting and Convenience

Trigger: Releases 1 and 2 meet their usability targets.

- Monthly cash flow and tax history.
- Historical balances and net worth.
- Expense grouping and itemization coverage.
- Budgets, CSV export, and price comparisons.

### F2 - Local OCR

Trigger: hosted extraction misses cost, privacy, latency, availability, or accuracy targets.

- Benchmark local engines on the same receipt set.
- Select by exact financial-field accuracy and maintenance cost.
- Add only the winning adapter behind the existing provider interface.

### F3 - Shared Access and Beneficiaries

Trigger: another user or household needs access, or mixed-person item allocation becomes frequent.

- Authentication and secure sessions.
- Household ownership and object authorization.
- Default and item-level beneficiaries.
- Protected backup and browser request controls.

### F4 - Remote Production Operations

Trigger: access moves beyond a trusted local machine or network.

- Hardened containers and internal networking.
- Least-privilege credentials and managed secrets.
- Controlled migrations, HTTPS, monitoring, and rollback.
- Encrypted off-host backups and CI/security gates.

### F5 - Advanced Audit and Reversal

Trigger: multiple users, compliance, or detailed correction history requires it.

- Immutable balance effects and audit events.
- Reversal and replacement workflows.
- Concurrency controls and exchange-rate records.

## Scope Guardrails

Do not delay Release 1 or Release 2 for:

- Authentication or household ownership.
- Local OCR.
- Public deployment.
- Kubernetes, n8n, or distributed services.
- Comprehensive scanner pipelines.
- Custom OCR training.
- Dashboard expansion.
- Full audit and reversal infrastructure.

Always preserve:

- Tracked migrations.
- Restorable backups.
- Backend-only provider credentials.
- Upload limits and private temporary storage.
- Atomic financial writes.
- Human confirmation of extracted receipts.
