import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Settings } from "./Settings";

// R1-19: reference data stays fresh for minutes, so a restore must refetch everything itself.

let restored: boolean;

beforeEach(() => {
    restored = false;
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        if (String(input).endsWith("/api/backup/restore") && init?.method === "POST") {
            restored = true;
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    });
});
afterEach(() => jest.restoreAllMocks());

function openSettingsWithCache() {
    const client = new QueryClient();
    client.setQueryData(["accounts"], []);
    client.setQueryData(["transactions"], []);
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter>
                <Settings />
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return client;
}

async function restoreFrom(name: string, content = "{}") {
    const file = new File([content], name, { type: "application/json" });
    // jsdom's File has no text().
    Object.defineProperty(file, "text", { value: async () => content });
    fireEvent.change(screen.getByLabelText(/Select Backup File/), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Import Backup" }));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, Restore" }));
}

describe("restore", () => {
    it("refetches every cached list after a successful restore", async () => {
        const client = openSettingsWithCache();
        await restoreFrom("backup.json");

        expect(
            await screen.findByText("Database restored. The app now shows the restored data."),
        ).toBeInTheDocument();
        expect(restored).toBe(true);
        expect(client.getQueryState(["accounts"])?.isInvalidated).toBe(true);
        expect(client.getQueryState(["transactions"])?.isInvalidated).toBe(true);
    });

    it("keeps the cache when the restore fails", async () => {
        (global.fetch as jest.Mock).mockImplementation(
            async () =>
                new Response(JSON.stringify({ message: "Bad backup" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" },
                }),
        );
        const client = openSettingsWithCache();
        await restoreFrom("backup.json");

        expect(await screen.findByText("Restore failed: Bad backup")).toBeInTheDocument();
        await waitFor(() => expect(client.getQueryState(["accounts"])?.isInvalidated).toBe(false));
    });

    it("shows the server's reason when the file is too large", async () => {
        (global.fetch as jest.Mock).mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({
                        message:
                            "This backup file is too large to restore. The limit is 50 MB. Nothing was changed.",
                        code: "PAYLOAD_TOO_LARGE",
                    }),
                    { status: 413, headers: { "Content-Type": "application/json" } },
                ),
        );
        const client = openSettingsWithCache();
        await restoreFrom("backup.json");

        expect(
            await screen.findByText(
                "Restore failed: This backup file is too large to restore. The limit is 50 MB. Nothing was changed.",
            ),
        ).toBeInTheDocument();
        expect(client.getQueryState(["accounts"])?.isInvalidated).toBe(false);
    });

    it("explains a 413 that comes without a readable body", async () => {
        (global.fetch as jest.Mock).mockImplementation(
            async () =>
                new Response("<html>Payload Too Large</html>", {
                    status: 413,
                    headers: { "Content-Type": "text/html" },
                }),
        );
        openSettingsWithCache();
        await restoreFrom("backup.json");

        expect(
            await screen.findByText(
                "Restore failed: This backup file is too large to restore. Nothing was changed.",
            ),
        ).toBeInTheDocument();
    });

    it("refuses a file that isn't JSON without calling the server", async () => {
        openSettingsWithCache();
        await restoreFrom("notes.json", "not json");

        expect(
            await screen.findByText(
                "Restore failed: This file isn't a Persofi backup (it isn't valid JSON). Nothing was changed.",
            ),
        ).toBeInTheDocument();
        expect(restored).toBe(false);
    });
});
