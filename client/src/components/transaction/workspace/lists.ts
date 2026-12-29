/** "a", "a and b", "a, b and c". */
export const joinNames = (names: string[]) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Active entries only, alphabetical: what the workspace pickers offer. */
export const byName = <T extends { name: string; active: boolean }>(list: T[]) =>
    list.filter((entry) => entry.active).sort((a, b) => a.name.localeCompare(b.name));

export type Choice = { id: number; name: string; active: boolean };

/** Active entries, plus the one already chosen even if it was deactivated since. */
export const choices = <T extends Choice>(list: T[] | undefined, chosen: number | null): T[] => {
    const all = list ?? [];
    const current = all.find((entry) => entry.id === chosen && !entry.active);
    return current ? [current, ...byName(all)] : byName(all);
};

export const nameOf = (entry: Choice) => (entry.active ? entry.name : `${entry.name} (inactive)`);
