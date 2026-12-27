import {
    chargeDay,
    dueMonths,
    isDue,
    parseDay,
    parseMonth,
    startMonthOnResume,
} from "../src/recurring-payment/DueMonths";

// R1-23 due rules, without a database.

const schedule = (overrides = {}) => ({
    active: true,
    startMonth: "2026-10",
    dayOfMonth: 5,
    ...overrides,
});
const none = new Set<string>();

describe("dueMonths", () => {
    it("lists every missed month, oldest first, across a year boundary", () => {
        expect(dueMonths(schedule(), none, "2027-02-10")).toEqual([
            "2026-10",
            "2026-11",
            "2026-12",
            "2027-01",
            "2027-02",
        ]);
    });

    it("is due on the charge date and not the day before", () => {
        const start = schedule({ startMonth: "2026-12" });
        expect(dueMonths(start, none, "2026-12-04")).toEqual([]);
        expect(dueMonths(start, none, "2026-12-05")).toEqual(["2026-12"]);
    });

    it("never lists a month before the start month, or a future start", () => {
        expect(dueMonths(schedule(), none, "2026-10-31")).toEqual(["2026-10"]);
        expect(dueMonths(schedule({ startMonth: "2027-01" }), none, "2026-12-31")).toEqual([]);
        expect(isDue(schedule(), "2026-09", "2026-12-31")).toBe(false);
    });

    it("leaves out recorded months", () => {
        expect(dueMonths(schedule(), new Set(["2026-11"]), "2026-12-31")).toEqual([
            "2026-10",
            "2026-12",
        ]);
    });

    it("lists nothing while paused, and restarts from the current month", () => {
        const paused = schedule({ active: false });
        expect(dueMonths(paused, none, "2026-12-31")).toEqual([]);
        const resumed = schedule({ startMonth: startMonthOnResume("2026-10", "2026-12-31") });
        expect(dueMonths(resumed, none, "2026-12-31")).toEqual(["2026-12"]);
        // A start still in the future is kept.
        expect(startMonthOnResume("2027-03", "2026-12-31")).toBe("2027-03");
    });
});

describe("chargeDay", () => {
    it.each([
        ["2026-02", 31, "2026-02-28"],
        ["2028-02", 31, "2028-02-29"],
        ["2028-02", 29, "2028-02-29"],
        ["2026-04", 31, "2026-04-30"],
        ["2026-12", 31, "2026-12-31"],
        ["2026-12", 5, "2026-12-05"],
    ])("charges %s on day %i as %s", (month, day, expected) => {
        expect(chargeDay(month, day)).toBe(expected);
    });

    it("comes due on the last day of a short month", () => {
        const last = schedule({ startMonth: "2026-04", dayOfMonth: 31 });
        expect(dueMonths(last, none, "2026-04-29")).toEqual([]);
        expect(dueMonths(last, none, "2026-04-30")).toEqual(["2026-04"]);
    });
});

describe("parsing", () => {
    it.each(["2026-13", "2026-1", "1999-12", "", null, 202612])("rejects month %p", (value) => {
        expect(() => parseMonth(value, "month")).toThrow("Month must be YYYY-MM");
    });
    it.each(["2026-02-30", "2026-12-26T00:00:00Z", "", undefined])("rejects day %p", (value) => {
        expect(() => parseDay(value, "today")).toThrow("Day must be a valid YYYY-MM-DD");
    });
});
