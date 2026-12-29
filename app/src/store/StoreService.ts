import { BaseService } from "../utilities/BaseService";
import { StoreJson } from "./StoreJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";
import { activeOnCreate } from "../utilities/activeFlag";
import { refusingTakenName, requireName } from "../utilities/catalogNames";

export class StoreService extends BaseService {
    constructor() {
        super(StoreService.name);
    }

    async get(): Promise<StoreJson[]> {
        this.logger.log(`Get all stores`);
        return (await this.prisma.store.findMany()).map(StoreJson.from);
    }

    async getById(id: number): Promise<StoreJson> {
        this.logger.log(`Get store by [id:${id}]`);

        const data = await this.prisma.store.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Store with [id:${id}] not found`);

        return StoreJson.from(data);
    }

    async create(store: StoreJson): Promise<StoreJson> {
        this.logger.log(`Create new store`, store);
        const active = activeOnCreate(store.isActive());
        const name = requireName(store.getName());

        return StoreJson.from(
            await refusingTakenName(
                "store",
                name,
                this.prisma.store.create({
                    data: {
                        name,
                        url: store.getUrl(),
                        active,
                    },
                }),
            ),
        );
    }

    async update(id: number, store: StoreJson): Promise<StoreJson> {
        this.logger.log(`Update store with [id=${id}]`);

        BadRequestError.throwIf(id != store.getId(), `Store id mismatch`);
        const name = requireName(store.getName());

        const existingStore = await this.getById(id);

        this.logger.log(`Update existing store`, existingStore);
        this.logger.log(`Store updated data`, store);

        return StoreJson.from(
            await refusingTakenName(
                "store",
                name,
                this.prisma.store.update({
                    where: { id },
                    data: {
                        name,
                        url: store.getUrl(),
                        active: store.isActive(),
                    },
                }),
            ),
        );
    }

    /** Deactivates a store; nothing else about it changes. */
    async deactivate(id: number): Promise<StoreJson> {
        this.logger.log(`Deactivate store with [id=${id}]`);

        return runPosting(async (tx) => {
            await tx.store.updateMany({ where: { id }, data: { active: false } });
            const store = await tx.store.findUnique({ where: { id } });
            NotFoundError.throwIf(!store, `Store with [id:${id}] not found`);
            return StoreJson.from(store);
        });
    }

    /**
     * Deletes a store, unless a transaction or recurring payment uses it: the database would clear
     * it there.
     */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete store with [id=${id}]`);

        await runPosting(async (tx) => {
            // Saving a transaction or recurring payment locks its store: one under way is waited
            // for and then counted.
            await tx.$queryRaw`SELECT id FROM Store WHERE id = ${id} FOR UPDATE`;
            const store = await tx.store.findUnique({ where: { id } });
            NotFoundError.throwIf(!store, `Store with [id:${id}] not found`);
            const where = { storeId: id };
            const uses =
                (await tx.transaction.count({ where })) +
                (await tx.recurringPayment.count({ where }));
            ConflictError.throwIf(
                uses > 0,
                `${store!.name} is used by transactions or recurring payments, so ` +
                    "it can't be deleted. Deactivate it instead.",
                "STORE_IN_USE",
            );
            await tx.store.delete({ where: { id } });
        });
    }
}
