// Names in the reference data. A category or product name is used once, active or not (R1-27).
// They have no unique index, because a database from before this rule may have repeats and must
// still start. Brand and store names have one (R1-29); people may share a name.

import { DbClient } from "./BaseService";
import BadRequestError from "./errors/BadRequestError";
import ConflictError from "./errors/ConflictError";

type Named = { id: number; name: string; active: boolean };

/** Without case, accents or outer spaces: "Cafés" and " cafes" are the same name. */
export const keyOf = (name: string) =>
    name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase();

/** The submitted name without outer spaces. */
export function requireName(name: unknown): string {
    if (typeof name !== "string" || name.trim() === "") {
        return BadRequestError.reject("Enter a name.", "name");
    }
    return name.trim();
}

/**
 * Lets one request at a time check and save a name or a parent, by locking the first category.
 * The catalog import locks them all, so it takes turns with these requests too. Call it before
 * the reads it protects. Returns false when there is no category to lock.
 */
export async function lockCatalogNames(tx: DbClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM Category ORDER BY id LIMIT 1 FOR UPDATE
    `;
    return rows.length > 0;
}

export function refuseTakenName(rows: Named[], name: string, what: "category" | "product"): void {
    const taken = rows.find((row) => keyOf(row.name) === keyOf(name));
    ConflictError.throwIf(
        taken !== undefined,
        `There is already ${taken?.active ? "a" : "an inactive"} ${what} named ` +
            `"${taken?.name}". Use that one, or choose another name.`,
        `${what.toUpperCase()}_EXISTS`,
    );
}

/** Brand and store names are unique in the database; says so instead of failing with a 500. */
export async function refusingTakenName<T>(
    what: "brand" | "store",
    name: string,
    save: Promise<T>,
): Promise<T> {
    try {
        return await save;
    } catch (error) {
        ConflictError.throwIf(
            (error as { code?: string }).code === "P2002",
            `There is already a ${what} named "${name}", active or not. Use that one, or choose ` +
                "another name.",
            `${what.toUpperCase()}_EXISTS`,
        );
        throw error;
    }
}

/** Whether the category `id` is `ancestor` or somewhere below it. */
export function isWithin(
    parentOf: Map<number, number | null>,
    id: number | null,
    ancestor: number,
): boolean {
    const seen = new Set<number>(); // Ends the walk if the data already has a loop.
    for (let at = id; at !== null && !seen.has(at); at = parentOf.get(at) ?? null) {
        if (at === ancestor) return true;
        seen.add(at);
    }
    return false;
}

/** One line per name that several categories, or several products, already have. Only reads. */
export async function findRepeatedNames(db: DbClient): Promise<string[]> {
    const orderBy = { id: "asc" } as const;
    const lines: string[] = [];
    for (const [what, rows] of [
        ["categories", await db.category.findMany({ orderBy })],
        ["products", await db.product.findMany({ orderBy })],
    ] as const) {
        const groups = new Map<string, Named[]>();
        for (const row of rows) {
            groups.set(keyOf(row.name), [...(groups.get(keyOf(row.name)) ?? []), row]);
        }
        for (const group of groups.values()) {
            if (group.length < 2) continue;
            const listed = group.map((row) => `"${row.name}" (id ${row.id})`).join(", ");
            lines.push(`These ${what} have the same name: ${listed}. Rename or delete the extras.`);
        }
    }
    return lines;
}
