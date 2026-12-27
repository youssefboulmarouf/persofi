import express, { Request, Response } from "express";
import handleAsync from "../utilities/HandleAsync";
import { IDEMPOTENCY_HEADER, parseIdempotencyKey } from "../transaction/Idempotency";
import { parseDay, parseMonth } from "./DueMonths";
import { parseId, parseRecurringPayment } from "./RecurringPaymentJson";
import { parseSelections, RecurringPaymentService } from "./RecurringPaymentService";

const router = express.Router();
const service = new RecurringPaymentService();

const routeId = (req: Request) => parseId(Number(req.params.id), "id");

router.get(
    "/",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await service.get());
    }),
);

// `today` is the user's local day: the server may run in another time zone.
router.get(
    "/due",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await service.getDue(parseDay(req.query.today, "today")));
    }),
);

router.post(
    "/due/drafts",
    handleAsync(async (req: Request, res: Response) => {
        const today = parseDay(req.body?.today, "today");
        // Required: a client that loses the answer must be able to ask again (R1-23-F7).
        const key = parseIdempotencyKey(req.get(IDEMPOTENCY_HEADER), true) as string;
        const selections = parseSelections(req.body?.payments);
        const { transactions, replayed } = await service.addDrafts(selections, today, key);
        if (replayed) res.setHeader("Idempotent-Replayed", "true");
        res.status(replayed ? 200 : 201).json(transactions);
    }),
);

router.post(
    "/",
    handleAsync(async (req: Request, res: Response) => {
        res.status(201).json(await service.create(parseRecurringPayment(req.body)));
    }),
);

router.put(
    "/:id",
    handleAsync(async (req: Request, res: Response) => {
        res.status(200).json(await service.update(routeId(req), parseRecurringPayment(req.body)));
    }),
);

router.delete(
    "/:id",
    handleAsync(async (req: Request, res: Response) => {
        await service.delete(routeId(req));
        res.status(204).send();
    }),
);

router.post(
    "/:id/pause",
    handleAsync(async (req: Request, res: Response) => {
        const today = parseDay(req.body?.today, "today");
        res.status(200).json(await service.setActive(routeId(req), false, today));
    }),
);

router.post(
    "/:id/resume",
    handleAsync(async (req: Request, res: Response) => {
        const today = parseDay(req.body?.today, "today");
        res.status(200).json(await service.setActive(routeId(req), true, today));
    }),
);

router.put(
    "/:id/skips/:month",
    handleAsync(async (req: Request, res: Response) => {
        const month = parseMonth(req.params.month, "month");
        await service.skip(routeId(req), month, parseDay(req.body?.today, "today"));
        res.status(204).send();
    }),
);

router.delete(
    "/:id/skips/:month",
    handleAsync(async (req: Request, res: Response) => {
        await service.undoSkip(routeId(req), parseMonth(req.params.month, "month"));
        res.status(204).send();
    }),
);

export default router;
