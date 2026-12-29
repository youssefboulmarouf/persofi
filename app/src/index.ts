import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import router from "./resources";
import { disconnectPrisma, prisma } from "./utilities/prisma";
import { findRepeatedNames } from "./utilities/catalogNames";
import Logger from "./utilities/Logger";
import { validateEnv } from "./utilities/validateEnv";
import { bodyParserErrors, RESTORE_BODY_LIMIT } from "./utilities/bodyParserErrors";

dotenv.config();
validateEnv();

const app = express();
let server: any;

app.use(cors());
// A full backup outgrows the default 100 KB after a few hundred transactions. This parser must
// come before the global one: once a body is parsed, express.json() skips it.
app.use("/api/backup/restore", express.json({ limit: RESTORE_BODY_LIMIT }));
app.use(express.json());

app.use("/api", router);
// After the routes: turns a body the parsers refused into the JSON error contract.
app.use(bodyParserErrors);

// Start the server only if not in test mode
if (process.env.NODE_ENV !== "test") {
    const port = Number(process.env.PORT) || 5000;
    const host = "0.0.0.0";

    server = app.listen(port, host, () => {
        console.log(`Server running on http://${host}:${port}`);
    });

    // Reported, never merged. The server runs either way.
    const logger = new Logger("CatalogNames");
    findRepeatedNames(prisma)
        .then((lines) => lines.forEach((line) => logger.warn(line)))
        .catch((error) => logger.error("Couldn't look for repeated names", error));

    const shutdown = (signal: string) => {
        console.log(`Received ${signal}, shutting down gracefully`);
        server.close(async () => {
            await disconnectPrisma();
            process.exit(0);
        });
    };

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
}

// Function to close the server (useful for Jest tests)
export const stopServer = () => {
    if (server) {
        server.close();
    }
};

export { app, server }; // Export for testing
