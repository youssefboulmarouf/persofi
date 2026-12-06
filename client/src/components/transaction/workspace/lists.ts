/** "a", "a and b", "a, b and c". */
export const joinNames = (names: string[]) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Active entries only, alphabetical: what the workspace pickers offer. */
export const byName = <T extends { name: string; active: boolean }>(list: T[]) =>
    list.filter((entry) => entry.active).sort((a, b) => a.name.localeCompare(b.name));
