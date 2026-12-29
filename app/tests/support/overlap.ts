import request from "supertest";
import { Prisma, PrismaClient } from "@prisma/client";
import { waitForBlockedSessions } from "./lockWaits";

/**
 * Stops `first` between its check and its commit by holding back its write, starts `second`, and
 * lets both go once MySQL reports the two of them waiting. Holds the rows of `table` after the id
 * `after` and the room for new ones, so what the requests write must be there.
 */
export async function overlapped(
    prisma: PrismaClient,
    table: "Category" | "Product",
    after: number,
    first: () => request.Test,
    second: () => request.Test,
): Promise<request.Response[]> {
    let release!: () => void;
    let held!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const holding = new Promise<void>((resolve) => (held = resolve));
    const blocking = prisma.$transaction(
        async (tx) => {
            // Only this isolation level also locks the room for new rows. In the primary key, a new
            // row is stopped before it exists; in another index, `second` would wait for that row.
            await tx.$queryRaw`
                SELECT id FROM ${Prisma.raw(table)} FORCE INDEX (PRIMARY)
                WHERE id > ${after} FOR UPDATE
            `;
            held();
            await released;
        },
        { timeout: 20_000, isolationLevel: "RepeatableRead" },
    );
    await holding;
    const running = [first().then((r) => r)];
    try {
        await waitForBlockedSessions(1);
        running.push(second().then((r) => r));
        await waitForBlockedSessions(2);
    } finally {
        release();
        await blocking;
    }
    return Promise.all(running);
}
