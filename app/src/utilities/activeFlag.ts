import BadRequestError from "./errors/BadRequestError";

/** Whether a new entry starts active: as submitted, and active when that is left out. */
export function activeOnCreate(active: unknown): boolean {
    if (active === undefined) return true;
    if (typeof active !== "boolean") {
        return BadRequestError.reject("Active must be true or false.", "active");
    }
    return active;
}
