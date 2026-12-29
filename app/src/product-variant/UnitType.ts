import { Prisma } from "@prisma/client";
import BadRequestError from "../utilities/errors/BadRequestError";

export enum UnitTypeEnum {
    L = "L",
    ML = "mL",
    KG = "Kg",
    G = "g",
    PIECE = "Piece",
    PACK = "Pack",
}

export function unitTypeFromString(type: string): UnitTypeEnum {
    const units = Object.values(UnitTypeEnum);
    BadRequestError.throwIf(
        !units.includes(type as UnitTypeEnum),
        `Unknown unit "${type}". Use one of: ${units.join(", ")}.`,
        "unitType",
    );
    return type as UnitTypeEnum;
}

const MAX_SIZE = "99999999.99";

/**
 * The size as submitted, refusing what isn't a plain number and what the database would round or
 * can't hold. Takes the original value: Number() turns true, [355] and "0x10" into numbers and
 * drops the last digits of a long text.
 */
export function parseUnitSize(value: unknown): Prisma.Decimal {
    const refuseIf = (condition: boolean, message: string) =>
        BadRequestError.throwIf(condition, message, "unitSize");
    const plain =
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && /^\d+(\.\d+)?$/.test(value));
    refuseIf(!plain, "The size must be a number above zero.");
    const size = new Prisma.Decimal(value as number | string);
    refuseIf(!size.greaterThan(0), "The size must be a number above zero.");
    refuseIf(size.greaterThan(MAX_SIZE), "The size is too large.");
    refuseIf(
        size.decimalPlaces() > 2,
        "The size can have at most two decimals. Use g or mL for an exact smaller size.",
    );
    return size;
}
