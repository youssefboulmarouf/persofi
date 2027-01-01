import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FC } from "react";
import DashboardTopCards from "./DashboardTopCards";
import {
    useCashFlowDailyInRange,
    useKpisInRange,
    useNetWorthByCurrency,
    useWeekdaySpendDistributionInRange,
} from "./DashboardSelectors";
import { storedDay } from "../common/Utilities";

// Dates are stored as midnight UTC of the day entered, which is the evening before in Montreal.
// Tests run in that zone: see jest.globalSetup.js.
beforeEach(() => jest.useFakeTimers("modern").setSystemTime(new Date("2027-01-01T20:15:00Z")));
afterEach(() => jest.useRealTimers());

const account = (id: number, accountType: string) => ({
    id,
    name: `Account ${id}`,
    accountType,
    currency: "CAD",
    active: true,
});
const accounts = [account(3, "Debit"), account(5, "Credit")];

const balance = (id: number, accountId: number, amount: number, date: string) => ({
    id,
    accountId,
    amount,
    date,
    transactionId: id,
});
// The first day of use: starting balances with a time, then entries of the same day without one.
const firstDay = [
    balance(10, 3, 2600, "2027-01-01T00:00:00.000Z"),
    balance(3, 3, 5000, "2027-01-01T18:38:25.348Z"),
    balance(8, 3, 4000, "2027-01-01T00:00:00.000Z"),
    balance(5, 5, 9000, "2027-01-01T18:40:52.136Z"),
    balance(9, 5, 8000, "2027-01-01T00:00:00.000Z"),
];

const expense = (id: number, grandTotal: number, date: string) => ({
    id,
    date,
    type: "Expense",
    processed: true,
    grandTotal,
    amount: 0,
    items: [],
});

/** What a dashboard hook returns for this data. */
function read<T>(hook: () => T, data: { balances?: object[]; transactions?: object[] }): T {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(["accounts"], accounts);
    client.setQueryData(["balances"], data.balances ?? []);
    client.setQueryData(["transactions"], data.transactions ?? []);
    let result: T;
    const Reader: FC = () => {
        result = hook();
        return null;
    };
    render(
        <QueryClientProvider client={client}>
            <Reader />
        </QueryClientProvider>,
    );
    return result!;
}

/** The current and previous month's figures on the cards, which come in this order. */
function cards() {
    const figures = screen.getAllByText(/^-?\d+\.\d{2}$/).map((el) => el.textContent);
    const [, , debit, debitBefore, credit, creditBefore] = figures;
    expect(figures).toHaveLength(8); // Cash, Debit, Credit, Saving
    return { debit: [debit, debitBefore], credit: [credit, creditBefore] };
}

it("runs in a time zone behind UTC", () => {
    expect(new Date("2027-01-01T00:00:00.000Z").getDate()).toBe(31);
});

it("reads a stored date as the day that was entered", () => {
    const day = storedDay("2027-01-01T00:00:00.000Z");
    expect([day.getFullYear(), day.getMonth(), day.getDate(), day.getHours()]).toEqual([
        2027, 0, 1, 0,
    ]);
});

it("shows the last posted balance, and nothing for the month before the first entry", () => {
    render(<DashboardTopCards accounts={accounts as any} balances={firstDay as any} />);
    expect(cards()).toEqual({ debit: ["2600.00", "0.00"], credit: ["8000.00", "0.00"] });
});

it("shows last month's closing balance, its last day included", () => {
    const balances = [
        balance(1, 3, 100, "2026-12-01T00:00:00.000Z"),
        balance(2, 3, 300, "2026-12-31T00:00:00.000Z"),
        balance(3, 3, 200, "2026-12-31T00:00:00.000Z"),
        balance(4, 3, 50, "2027-01-01T00:00:00.000Z"),
    ];
    render(<DashboardTopCards accounts={accounts as any} balances={balances as any} />);
    expect(cards().debit).toEqual(["50.00", "200.00"]);
});

it("counts the last posted balances in the net worth", () => {
    expect(read(useNetWorthByCurrency, { balances: firstDay })).toEqual([
        { currency: "CAD", value: 2600 - 8000 },
    ]);
});

describe("spending", () => {
    const transactions = [
        expense(1, 10, "2026-12-31T00:00:00.000Z"),
        expense(2, 20, "2027-01-01T00:00:00.000Z"),
        expense(3, 40, "2027-01-02T00:00:00.000Z"),
    ];
    const january1 = { start: new Date(2027, 0, 1), end: new Date(2027, 0, 1) };

    it("counts a day's own entries when filtered to that day", () => {
        expect(read(() => useKpisInRange(january1), { transactions }).spend).toBe(20);
    });

    it("puts each entry on its own day", () => {
        const { dates, expense: spent } = read(() => useCashFlowDailyInRange(), { transactions });
        expect(dates).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
        expect(spent).toEqual([10, 20, 40]);
    });

    it("puts each entry on its own weekday", () => {
        // Thursday, Friday and Saturday.
        expect(read(() => useWeekdaySpendDistributionInRange(), { transactions }).series).toEqual([
            0, 0, 0, 10, 20, 40, 0,
        ]);
    });
});
