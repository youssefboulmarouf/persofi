import BadRequestError from "../utilities/errors/BadRequestError";

// Which months of a recurring payment are due (R1-23). Pure: months are "YYYY-MM" and days
// "YYYY-MM-DD", which compare correctly as text and carry no time zone.

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Bounds how many months a mistyped start month can make due. */
const EARLIEST_MONTH = "2000-01";

export interface Schedule {
    active: boolean;
    startMonth: string;
    dayOfMonth: number;
}

export function parseMonth(value: unknown, field: string): string {
    if (typeof value !== "string" || !MONTH.test(value) || value < EARLIEST_MONTH) {
        return BadRequestError.reject("Month must be YYYY-MM, 2000-01 or later", field);
    }
    return value;
}

/** The user's calendar day. The client sends it, since the server may run in another zone. */
export function parseDay(value: unknown, field: string): string {
    const valid =
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) &&
        // Date.parse may roll 2026-02-30 over to March.
        new Date(value).toISOString().slice(0, 10) === value;
    return valid ? value : BadRequestError.reject("Day must be a valid YYYY-MM-DD", field);
}

export const monthOf = (day: string): string => day.slice(0, 7);

/** The day a month is charged; day 29-31 falls on the last day of a shorter month. */
export function chargeDay(month: string, dayOfMonth: number): string {
    const [year, number] = month.split("-").map(Number);
    // Day 0 of the next month is the last day of this one.
    const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return `${month}-${String(Math.min(dayOfMonth, lastDay)).padStart(2, "0")}`;
}

function nextMonth(month: string): string {
    const [year, number] = month.split("-").map(Number);
    return number === 12
        ? `${year + 1}-01`
        : `${String(year).padStart(4, "0")}-${String(number + 1).padStart(2, "0")}`;
}

/** Whether a month without an occurrence is due on `today`. */
export function isDue(schedule: Schedule, month: string, today: string): boolean {
    return (
        schedule.active &&
        month >= schedule.startMonth &&
        chargeDay(month, schedule.dayOfMonth) <= today
    );
}

/** Due months, oldest first. `recorded` are the months already added or skipped. */
export function dueMonths(
    schedule: Schedule,
    recorded: ReadonlySet<string>,
    today: string,
): string[] {
    const due: string[] = [];
    for (let month = schedule.startMonth; month <= monthOf(today); month = nextMonth(month)) {
        if (!recorded.has(month) && isDue(schedule, month, today)) due.push(month);
    }
    return due;
}

/** Resuming starts from the current month, so months missed while paused don't come due. */
export const startMonthOnResume = (startMonth: string, today: string): string =>
    startMonth > monthOf(today) ? startMonth : monthOf(today);
