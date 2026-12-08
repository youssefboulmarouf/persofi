// R1-11 baseline / R1-21 rerun: times the API calls the current Transactions page makes, over real HTTP.
// Runs inside the test image against a server started from dist/, on a disposable database.
const BASE = process.env.API ?? "http://127.0.0.1:5000/api";
const RUNS = 30;
const WARMUP = 3;

async function call(method, path, body) {
    const started = process.hrtime.bigint();
    const res = await fetch(BASE + path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
    return { ms, bytes: Buffer.byteLength(text), json: text ? JSON.parse(text) : null };
}

function stats(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const at = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
    return { median: at(0.5).toFixed(1), p95: at(0.95).toFixed(1), max: sorted.at(-1).toFixed(1) };
}

async function timed(label, fn) {
    for (let i = 0; i < WARMUP; i++) await fn(i);
    const samples = [];
    for (let i = 0; i < RUNS; i++) samples.push(await fn(i + WARMUP));
    const s = stats(samples);
    console.log(`| ${label} | ${s.median} | ${s.p95} | ${s.max} |`);
}

const item = (n) => ({
    description: `Baseline item ${n}`,
    quantity: 1,
    unitPrice: 2.5,
    lineTotal: 2.5,
    variantId: null,
    brandId: null,
    categoryId: null,
});

function expense(accountId, itemCount) {
    const subtotal = 2.5 * itemCount;
    return {
        date: new Date().toISOString(),
        type: "Expense",
        notes: "R1-11 baseline",
        processed: false,
        payAccountId: accountId,
        counterpartyAccountId: null,
        storeId: null,
        personId: null,
        refundOfId: null,
        subtotal,
        taxTotal: 0,
        grandTotal: subtotal,
        amount: 0,
        items: Array.from({ length: itemCount }, (_, n) => item(n + 1)),
    };
}

async function main() {
    // A dedicated account, initialized through the API, so processing has a starting balance.
    const account = (
        await call("POST", "/accounts", {
            id: 0,
            name: "R1-11 Baseline",
            accountType: "Debit",
            currency: "CAD",
            active: true,
        })
    ).json;
    await fetch(BASE + "/transactions/process", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "r1-11-init" },
        body: JSON.stringify({
            ...expense(account.id, 0),
            type: "Init_Balance",
            payAccountId: null,
            counterpartyAccountId: account.id,
            subtotal: 0,
            grandTotal: 0,
            amount: 100000,
            items: [],
        }),
    }).then(async (r) => {
        if (!r.ok) throw new Error(`init balance → ${r.status}: ${await r.text()}`);
    });

    const list = await call("GET", "/transactions");
    const items = list.json.reduce((n, t) => n + (t.items?.length ?? 0), 0);
    console.log(
        `Data volume: ${list.json.length} transactions, ${items} items; list payload ${(list.bytes / 1024).toFixed(1)} KiB`,
    );
    console.log(`Runs: ${RUNS} after ${WARMUP} warm-up calls each; times in ms.\n`);
    console.log("| Call | Median | p95 | Max |");
    console.log("|---|---|---|---|");

    await timed("GET /api/transactions (list load)", async () => (await call("GET", "/transactions")).ms);
    await timed("GET /api/balances", async () => (await call("GET", "/balances")).ms);

    const drafts = [];
    await timed("POST /api/transactions (draft, 1 item)", async () => {
        const r = await call("POST", "/transactions", expense(account.id, 1));
        drafts.push(r.json.id);
        return r.ms;
    });
    await timed("POST /api/transactions (draft, 5 items)", async () => {
        const r = await call("POST", "/transactions", expense(account.id, 5));
        drafts.push(r.json.id);
        return r.ms;
    });
    await timed("POST /api/transactions/:id/process", async (i) => {
        return (await call("POST", `/transactions/${drafts[i]}/process`)).ms;
    });
    // What the R1-11 UI waited for after saving: the mutation, then the invalidated list refetch.
    await timed("Create draft + list refetch (UI save, R1-11)", async () => {
        const created = await call("POST", "/transactions", expense(account.id, 1));
        const refetch = await call("GET", "/transactions");
        return created.ms + refetch.ms;
    });
    let next = WARMUP + RUNS;
    await timed("Process + list and balances refetch (UI process, R1-11)", async () => {
        const processed = await call("POST", `/transactions/${drafts[next++]}/process`);
        const [txs, balances] = await Promise.all([call("GET", "/transactions"), call("GET", "/balances")]);
        return processed.ms + Math.max(txs.ms, balances.ms);
    });
    // R1-19: the caches take the save's answer, so a save is the mutation alone.
    await timed("Create draft, no refetch (UI save, R1-19)", async () => {
        return (await call("POST", "/transactions", expense(account.id, 1))).ms;
    });
    // R1-19: processing refetches only balances, and only where they are shown (worst case here).
    await timed("Process + balances refetch (UI process, R1-19)", async () => {
        const draft = await call("POST", "/transactions", expense(account.id, 1));
        const processed = await call("POST", `/transactions/${draft.json.id}/process`);
        const balances = await call("GET", "/balances");
        return processed.ms + balances.ms;
    });

    const after = await call("GET", "/transactions");
    console.log(`\nAfter the run: ${after.json.length} transactions (all on the disposable database).`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
