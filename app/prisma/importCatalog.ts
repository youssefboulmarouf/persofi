// One-time import of CATALOG into a database that already has data. The seed can't do this: it
// only fills an empty one.
//
//   node dist/prisma/importCatalog.js            shows what would change; writes nothing
//   node dist/prisma/importCatalog.js --apply    makes the changes, all or none
//
// It only adds, apart from the few renames, moves and removals listed in catalog.ts. Names are
// compared without case or accents. What exists is kept as it is, wherever the user put it, and
// a product that has variants gets no more, so running it again changes nothing.

import { Prisma, PrismaClient } from "@prisma/client";
import {
    CATALOG,
    MOVE_CATEGORIES,
    MOVE_PRODUCTS,
    REMOVE_CATEGORIES,
    RENAME_CATEGORIES,
    RENAME_PRODUCTS,
} from "./catalog";
import { parseUnitSize, unitTypeFromString } from "../src/product-variant/UnitType";

type Db = Prisma.TransactionClient;

export function parseVariant(text: string) {
    const match = /^(\S+) (\S+) (.+)$/.exec(text);
    try {
        if (!match) throw new Error('Write it as "<size> <unit> <description>".');
        return {
            unitSize: parseUnitSize(match[1]),
            unitType: unitTypeFromString(match[2]),
            description: match[3],
        };
    } catch (error) {
        const reason = error as Error;
        reason.message = `Invalid variant in the catalog: "${text}". ${reason.message}`;
        throw reason;
    }
}

/** Like the database's collation: "Cafés" and "cafes" are the same name. */
export const keyOf = (name: string) =>
    name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase();

function indexByName<T extends { name: string }>(rows: T[], what: string): Map<string, T> {
    const index = new Map<string, T>();
    for (const row of rows) {
        const key = keyOf(row.name);
        if (index.has(key)) {
            throw new Error(`There are two ${what} named "${row.name}". Rename or delete one.`);
        }
        index.set(key, row);
    }
    return index;
}

/** The names that are the same as an earlier one, compared the way the import does it. */
export function repeatedNames(names: string[]): string[] {
    const keys = names.map(keyOf);
    return names.filter((_, i) => keys.indexOf(keys[i]) !== i);
}

export function assertNoRepeats(catalog: typeof CATALOG): void {
    const groups = Object.values(catalog);
    const repeated = [
        ...repeatedNames([...Object.keys(catalog), ...groups.flatMap((g) => Object.keys(g))]),
        ...repeatedNames(groups.flatMap((g) => Object.values(g)).flatMap((p) => Object.keys(p))),
    ];
    if (repeated.length > 0) {
        throw new Error(`The catalog lists these names more than once: ${repeated.join(", ")}`);
    }
}

/**
 * Brings the database up to the catalog and returns one line per change. With `apply` false it
 * only reads. Call it first in a database transaction, so a failure leaves nothing behind.
 */
export async function importCatalog(db: Db, apply: boolean): Promise<string[]> {
    assertNoRepeats(CATALOG);
    if (apply) {
        // Before the first read, so that everything read below is current. Saving an item, product
        // or recurring payment locks its category too: one under way is waited for and then seen,
        // and a later one waits until this is done. So no category in use is deleted, which would
        // clear it on those rows, and no category moves meanwhile.
        await db.$queryRaw`SELECT id FROM Category ORDER BY id FOR UPDATE`;
    }
    const changes: string[] = [];
    const categories = indexByName(await db.category.findMany(), "categories");
    const products = indexByName(
        await db.product.findMany({ include: { _count: { select: { variants: true } } } }),
        "products",
    );
    for (const { from, to } of RENAME_CATEGORIES) {
        const existing = categories.get(keyOf(from));
        // With both names in use, the user keeps two categories; neither is touched.
        if (!existing || categories.has(keyOf(to))) continue;
        changes.push(`Rename category ${existing.name} to ${to}`);
        if (apply) await db.category.update({ where: { id: existing.id }, data: { name: to } });
        categories.delete(keyOf(from));
        categories.set(keyOf(to), { ...existing, name: to });
    }
    for (const { from, to } of RENAME_PRODUCTS) {
        const existing = products.get(keyOf(from));
        // As above: with both names in use, neither is touched.
        if (!existing || products.has(keyOf(to))) continue;
        changes.push(`Rename product ${existing.name} to ${to}`);
        if (apply) await db.product.update({ where: { id: existing.id }, data: { name: to } });
        products.delete(keyOf(from));
        products.set(keyOf(to), { ...existing, name: to });
    }
    const nameOf = new Map([...categories.values()].map((c) => [c.id, c.name]));
    const parentOf = new Map([...categories.values()].map((c) => [c.id, c.parentCategoryId]));
    // Stands for the id of a category that a run without --apply doesn't create.
    const NEW = 0;

    /** Whether `id` is the category `ancestor` or somewhere below it. */
    function isWithin(id: number | null, ancestor: number): boolean {
        const seen = new Set<number>(); // Ends the walk if the data already has a loop.
        for (let at = id; at !== null && !seen.has(at); at = parentOf.get(at) ?? null) {
            if (at === ancestor) return true;
            seen.add(at);
        }
        return false;
    }

    async function category(name: string, parentCategoryId: number | null, path: string) {
        const existing = categories.get(keyOf(name));
        if (!existing) {
            changes.push(`Add category ${path}`);
            if (!apply) return NEW;
            return (await db.category.create({ data: { name, active: true, parentCategoryId } }))
                .id;
        }
        const move = MOVE_CATEGORIES.find((m) => m.name === name);
        const from = move && categories.get(keyOf(move.from));
        if (from && existing.parentCategoryId === from.id) {
            if (isWithin(parentCategoryId, existing.id)) {
                throw new Error(
                    `Can't move category ${name} to ${path}: that place is inside ${name} ` +
                        "itself. Change its parent under Categories, then run this again.",
                );
            }
            changes.push(`Move category ${name} from ${from.name} to ${path}`);
            parentOf.set(existing.id, parentCategoryId);
            if (apply) {
                await db.category.update({
                    where: { id: existing.id },
                    data: { parentCategoryId },
                });
            }
        }
        return existing.id;
    }

    for (const [parent, children] of Object.entries(CATALOG)) {
        const parentId = await category(parent, null, parent);
        for (const [child, items] of Object.entries(children)) {
            const path = `${parent} > ${child}`;
            const categoryId = await category(child, parentId, path);
            for (const [name, texts] of Object.entries(items)) {
                const variants = texts.map(parseVariant);
                const listed = texts.join(", ");
                const existing = products.get(keyOf(name));
                if (!existing) {
                    changes.push(`Add product ${path} > ${name}: ${listed}`);
                    if (apply) {
                        await db.product.create({
                            data: {
                                name,
                                active: true,
                                categoryId,
                                variants: {
                                    create: variants.map((v) => ({ ...v, active: true })),
                                },
                            },
                        });
                    }
                    continue;
                }
                const move = MOVE_PRODUCTS.find((m) => m.name === name);
                if (move && keyOf(nameOf.get(existing.categoryId) ?? "") === keyOf(move.from)) {
                    changes.push(`Move product ${name} from ${move.from} to ${path}`);
                    if (apply) {
                        await db.product.update({
                            where: { id: existing.id },
                            data: { categoryId },
                        });
                    }
                }
                // An inactive product was put aside by the user; it needs no variants.
                if (existing.active && existing._count.variants === 0) {
                    changes.push(`Add variants to ${name}: ${listed}`);
                    if (apply) {
                        await db.productVariant.createMany({
                            data: variants.map((v) => ({
                                ...v,
                                active: true,
                                productId: existing.id,
                            })),
                        });
                    }
                }
            }
        }
    }

    for (const { name, parent } of REMOVE_CATEGORIES) {
        const existing = categories.get(keyOf(name));
        const expected = categories.get(keyOf(parent));
        if (!existing || !expected || existing.parentCategoryId !== expected.id) continue;
        const where = { categoryId: existing.id };
        const uses =
            (await db.category.count({ where: { parentCategoryId: existing.id } })) +
            (await db.product.count({ where })) +
            (await db.transactionItem.count({ where })) +
            (await db.recurringPayment.count({ where }));
        if (uses > 0) continue;
        changes.push(`Delete unused category ${parent} > ${name}`);
        if (apply) await db.category.delete({ where: { id: existing.id } });
    }
    return changes;
}

async function main() {
    const args = process.argv.slice(2);
    const unknown = args.filter((arg) => arg !== "--apply");
    if (unknown.length > 0) throw new Error(`Unknown option: ${unknown.join(" ")}`);
    const apply = args.includes("--apply");
    const prisma = new PrismaClient();
    try {
        const changes = await prisma.$transaction((tx) => importCatalog(tx, apply), {
            maxWait: 10_000,
            timeout: 120_000,
        });
        changes.forEach((change) => console.log(change));
        const count = `${changes.length} ${changes.length === 1 ? "change" : "changes"}`;
        if (apply) console.log(`\nDone: ${count} made.`);
        else console.log(`\n${count} to make. Nothing was written; add --apply to make them.`);
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        console.error("Nothing was changed.");
        process.exit(1);
    });
}
