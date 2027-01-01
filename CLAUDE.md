# Persofi — Claude Context

Personal finance web app. **Scope: single-user, local-first, trusted local machine.** No auth, no public deployment — these are deliberately deferred (see Scope guardrails).

## Authoritative docs

- [docs/ROADMAP.md](docs/ROADMAP.md) — release sequence, current position, critical path.
- [docs/EXECUTION_PLAN.md](docs/EXECUTION_PLAN.md) — numbered steps (1–23) with acceptance criteria. Read the relevant step before starting work.
- [docs/tasks/TASKS_RELEASE_1.md](docs/tasks/TASKS_RELEASE_1.md) — Release 1 task list (R1-01..R1-21) with known defects D1–D10. Tick tasks here as they complete. Later releases get their own file: `docs/tasks/TASKS_RELEASE_<N>.md`.
- [docs/FUTURE_ENHANCEMENTS.md](docs/FUTURE_ENHANCEMENTS.md) — product priorities, decision rules, deferred work.
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — env vars, commands, migrations, backups, safety rules.

If this file and the docs disagree, the docs win; update this file.

## Stack & layout

- `app/` — backend: Express + TypeScript + Prisma (MySQL 8). One folder per entity under `app/src/` (account, balance, brand, category, person, product, product-variant, store, transaction, transaction-item, recurring-payment, backup). Shared code in `app/src/utilities/` (incl. `prisma.ts`, `errors/`). Jest integration tests in `app/tests/`.
- `client/` — frontend: Create React App + TypeScript, MUI, TanStack React Query, axios, ApexCharts. API calls in `client/src/api/`, hooks in `client/src/hooks/`, UI in `client/src/components/` (note: dashboard folder is spelled `dashborad`).
- `scripts/` — `run-backend-tests.sh`, `verify-migrations.sh`.
- Compose: `docker-compose.dev.yml` (dev), `docker-compose.yml` (prod-like local), `compose.test.yaml` (test harness).

## Commands

- Backend tests (authoritative): `scripts/run-backend-tests.sh` from repo root. Spins up a disposable MySQL on tmpfs, migrates, seeds, runs Jest serially, cleans up. Needs Docker.
- Quality gates (run in both `app/` and `client/`): `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`. Lint fails on errors only; warnings exist. CRA may treat warnings as errors under `CI=true`.
- Client tests: `cd client && CI=true npx react-scripts test --watchAll=false` (React Testing Library; mock `fetch`. `client/package.json` maps React Router 7 to its CommonJS build for CRA's Jest).
- Run app: `docker compose --file docker-compose.dev.yml up --build`.
- New migration: `cd app && npm run init-db` (wraps `prisma migrate dev`).

## Current status (as of 2026-12-26)

- **M0 stabilization (STAB-001..006): complete.** Don't re-create it as backlog work.
- **R1A / Phase 1 tasks R1-01..R1-10: complete** (posting matrix, decimal money, effect calculator, atomic/race-safe posting under READ COMMITTED + row locks, Save & Process endpoints with `Idempotency-Key`, refund limits, error contract with `code`/`field`, full posting-matrix coverage over HTTP).
- **Phase 1 gate: signed off 2026-12-04.** R1-11 baseline recorded 2026-12-05 (Measurements in `docs/tasks/TASKS_RELEASE_1.md`; rerun API timings with `scripts/measure-api-timings.sh`). R1-12 workspace route and R1-13 quick expense entry done 2026-12-05 (category stays on items; R1-13 has a basic Save Draft, R1-17 the rest). R1-14 remembered defaults and recent ranking, R1-15 inline itemization, R1-16 other types and R1-17 Save Draft / Save & Process with idempotency keys done 2026-12-05 (starting balance stays in account setup; drafts are edited in the workspace; after a save the saved transaction opens). R1-18 server list order (date desc, id desc), status chip/filter and click-to-open rows done 2026-12-05. R1-19 targeted cache updates, staleTimes (30 s transactions / 5 min reference data) and one reference-data fetch per workspace done 2026-12-06. R1-20 parity checklist passed in Chrome (28/28), draft delete added to the workspace and list, legacy transaction dialogs removed 2026-12-07. R1-21 acceptance done 2026-12-08: simple expense 12 s median by stopwatch, no dialog in itemized entry, failures keep the form and retries save once, backup round trip identical, all gates green. **Phase 2 gate / Release 1 signed off 2026-12-08.** **R1C, added after the sign-off:** R1-22 Process all drafts in date order (and the plain-words `BACKDATED_TRANSACTION` message) done 2026-12-26; R1-23 recurring monthly payments (`app/src/recurring-payment/`, `client/src/components/recurring/`, Due panel on the dashboard and transactions page) done 2026-12-26. Next: R2A receipt foundation (plan steps 10–15); its task file will be `docs/tasks/TASKS_RELEASE_2.md`.
- Integration tests pin transaction and starting-balance dates (e.g. 2030-01-01 / 2030-01-15). Mixing a hardcoded posting date with `new Date()` balances fails later as `BACKDATED_TRANSACTION`.
- **R1D product catalog, added 2026-12-27:** R1-24 catalog import (`app/prisma/catalog.ts`, `importCatalog.ts`) done and run on the real data 2026-12-28; R1-25 (deleting catalog data in use is refused; the dialogs deactivate instead) done 2026-12-28; R1-26 (g and mL, inexact sizes refused) done 2026-12-28; R1-27 (no repeated category or product names, no category loops; `app/src/utilities/catalogNames.ts`) done 2026-12-29; R1-28 (category picker grouped by parent, `client/src/components/common/CategoryPicker.tsx`) done 2026-12-29; R1-29 (the same protection for brands, stores and people) done 2026-12-29. R1-30 (new entries respect the Active switch) done 2026-12-29. R1-31 (drafts keep what was deactivated since) done 2026-12-29. **R1D complete.**
- **R1E daily-use improvements, added 2027-01-01 (before R2A):** R1-32 (ids hidden behind a Show ids checkbox, `client/src/components/common/showIds.tsx`) and R1-39 (dashboard balances and days; read stored dates with `storedDay` in `client/src/components/common/Utilities.tsx`, never in local time) done 2027-01-01. Open: R1-33 menu highlight, R1-34 sorting and the recurring table, R1-35 recurring tax, R1-36 income deductions, R1-37 payroll, R1-38 investing accounts, R1-40 month and weekday heatmap.
- Remaining: R1E, R2A receipt foundation (steps 10–15), R2B reconciliation/aliases (16–20), R3 measured optimization (21–23).
- Work item IDs referenced in the plan: FIN-*, DOM-*, REC-*, AUTH-*, SPIKE-001 (see plan §8 for mapping).

## Key design rules

- Financial writes are atomic (single Prisma `$transaction`: transaction + items + balance effects + processed flag). Failures leave no partial state.
- Save & Process and receipt confirmation must be idempotent — never apply balances twice.
- Processed transactions are immutable (no edit/delete/re-process).
- Decimal-safe math; no float equality. Release 1 assumes one shared currency/unit across accounts; multi-currency support and conversion are deferred.
- Transaction total is independent of item rows; itemization is optional. Itemization state (NOT_ITEMIZED / PARTIAL / NEEDS_REVIEW / COMPLETE) is derived, not persisted, unless proven necessary. Don't add a fake summary item.
- Receipts (future): extraction output is untrusted draft data, runtime-validated against a strict schema, never writes financial records, never invents entity IDs. Human confirmation required. Aliases learned only from confirmed choices. Provider behind `ReceiptExtractionProvider` interface; keys backend-only (never `REACT_APP_*`).
- Receipt models stay single-user — no `userId`/`householdId`.
- Use the shared `PrismaClient` from `app/src/utilities/prisma.ts`; never construct a new one in services (tests may own one if they disconnect in `afterAll`).

## Definition of done

A task is ticked in `docs/tasks/` only when every point below holds. Go through it before saying a task is done.

1. **Acceptance criteria, one by one.** Copy the task's criteria and mark each met, naming the test that proves it. If any is blocked (e.g. on a later task), leave the box unticked and write down what's open and why.
2. **Assert the cause, not just the status.** Every rejection test checks status, the error `code` in the response body, and that nothing was written (balances, `processed`, items). A status-only assertion can pass for the wrong reason.
3. **Concurrency tests force the overlap.** Pause one side, wait for MySQL to report the lock wait (`tests/support/lockWaits.ts`), then release. `Promise.all` alone may just run the requests one after the other.
4. **Break the protection and watch the test fail.** Temporarily remove the lock, check or rule under test, confirm the test fails, then restore it.
5. **Test new error paths end to end over HTTP.** The client sees only what `handleAsync` sends; a unit test that the error exists isn't enough.
6. **Trace the call order for new rules.** Check which validators or checks run before the new one on create, update and process, so it actually runs.
7. **UI: no silent failures.** Every early `return` and `catch` in a handler shows the user why; search the diff for `return;` and `console.log`.
8. **Review the diff before handing it over**, against points 1–7 (or run `/code-review`).
9. **One commit per task, and the message matches its contents.** Follow-ups get their own accurately titled commit.

## Safety rules

- Never edit an applied migration; add new timestamped, additive migrations and review the SQL.
- Never run `prisma migrate reset` / `prisma db push` / destructive SQL against retained data.
- Never delete the MySQL Docker volume without a verified backup and explicit user intent.
- Never commit `.env`, backups, DB dumps, receipt images, or provider keys.
- Back up (Settings → JSON export) before schema migrations or restores; verify backup/restore round-trip when backed-up tables change.

## Scope guardrails

Don't pull these into Release 1/2: authentication, households/beneficiaries, local OCR, public deployment, Kubernetes/n8n/distributed services, scanner pipelines, custom OCR training, dashboard expansion, full audit/reversal infra. They're F1–F5 tracks activated only by a documented trigger.

## Env vars

Backend: `DATABASE_URL` (required in production; startup validation rejects blank), `NODE_ENV`, `PORT` (default 5000). Frontend: `REACT_APP_API_BASE_URL` (public, baked in at build). Templates: `app/.env.example`, `client/.env.example`. Local Compose uses MySQL root with empty password — accepted for local scope only.
