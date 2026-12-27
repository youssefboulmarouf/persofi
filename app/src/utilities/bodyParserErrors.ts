import { NextFunction, Request, Response } from "express";
import Logger from "./Logger";

/** Largest backup file POST /api/backup/restore accepts. Every other route keeps 100 KB. */
export const RESTORE_BODY_LIMIT_MB = 50;
export const RESTORE_BODY_LIMIT = `${RESTORE_BODY_LIMIT_MB}mb`;

const logger = new Logger("BodyParserErrors");

/**
 * Express error handler for bodies refused by express.json(). Without it Express answers with an
 * HTML page, which the client can't read. Answers in the same shape as handleAsync.
 */
export function bodyParserErrors(err: any, req: Request, res: Response, next: NextFunction) {
    if (res.headersSent) return next(err);

    if (err?.type === "entity.too.large") {
        logger.error(`Request body too large on ${req.method} ${req.originalUrl}`, err);
        const restore = req.originalUrl.startsWith("/api/backup/restore");
        return res.status(413).json({
            name: "PayloadTooLargeError",
            message: restore
                ? `This backup file is too large to restore. The limit is ${RESTORE_BODY_LIMIT_MB} MB. Nothing was changed.`
                : "The request is too large.",
            code: "PAYLOAD_TOO_LARGE",
        });
    }
    if (err?.type === "entity.parse.failed") {
        logger.error(`Malformed JSON on ${req.method} ${req.originalUrl}`, err);
        return res.status(400).json({
            name: "BadRequestError",
            message: "The request body is not valid JSON.",
            code: "INVALID_JSON",
        });
    }
    return next(err);
}
