import express, { Request, Response } from "express";
import handleAsync from "../utilities/HandleAsync";
import { TransactionService, WriteResult } from "./TransactionService";
import { TransactionJson } from "./TransactionJson";
import { IDEMPOTENCY_HEADER, parseIdempotencyKey } from "./Idempotency";
import BadRequestError from "../utilities/errors/BadRequestError";

const router = express.Router();
const transactionService = new TransactionService();

function idempotencyKey(req: Request, required: boolean): string | null {
    return parseIdempotencyKey(req.get(IDEMPOTENCY_HEADER), required);
}

function routeId(req: Request): number {
    const id = Number(req.params.id);
    BadRequestError.throwIf(
        !Number.isInteger(id) || id <= 0,
        "Transaction id must be a positive integer",
        "id",
    );
    return id;
}

/** A replay answers 200 with the stored transaction and says so in a header. */
function respond(res: Response, result: WriteResult, status: number): void {
    if (result.replayed) {
        res.setHeader("Idempotent-Replayed", "true");
    }
    res.status(result.replayed ? 200 : status).json(result.transaction);
}

router.get(
    "/",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await transactionService.get());
    }),
);

router.get(
    "/:id",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await transactionService.getById(Number(req.params.id)));
    }),
);

router.get(
    "/:id/refundable",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await transactionService.getRefundable(Number(req.params.id)));
    }),
);

router.post(
    "/",
    handleAsync(async (req: Request, res: Response) => {
        const key = idempotencyKey(req, false);
        respond(res, await transactionService.create(TransactionJson.from(req.body), key), 201);
    }),
);

// Save & Process for a new transaction. Declared before "/:id/..." routes for readability; the
// paths can't collide because "/process" has one segment.
router.post(
    "/process",
    handleAsync(async (req: Request, res: Response) => {
        const key = idempotencyKey(req, true) as string;
        respond(
            res,
            await transactionService.createAndProcess(TransactionJson.from(req.body), key),
            201,
        );
    }),
);

router.post(
    "/:id/process",
    handleAsync(async (req: Request, res: Response) => {
        // Optional here: posting a stored draft is already single-shot (a second call is a 409);
        // a key lets a client retry and get the result instead.
        const key = idempotencyKey(req, false);
        // Optional too: the draft as the client showed it, so an edit made since is caught.
        const expected =
            req.body?.expected === undefined ? null : TransactionJson.from(req.body.expected);
        respond(res, await transactionService.processTransaction(routeId(req), key, expected), 201);
    }),
);

router.put(
    "/:id",
    handleAsync(async (req: Request, res: Response) => {
        const key = idempotencyKey(req, false);
        respond(
            res,
            await transactionService.update(routeId(req), TransactionJson.from(req.body), key),
            200,
        );
    }),
);

// Save & Process for an existing draft.
router.put(
    "/:id/process",
    handleAsync(async (req: Request, res: Response) => {
        const key = idempotencyKey(req, true) as string;
        respond(
            res,
            await transactionService.updateAndProcess(
                routeId(req),
                TransactionJson.from(req.body),
                key,
            ),
            200,
        );
    }),
);

router.delete(
    "/:id",
    handleAsync(async (req: Request, res: Response) => {
        await transactionService.delete(Number(req.params.id));
        res.status(204).send();
    }),
);

export default router;
