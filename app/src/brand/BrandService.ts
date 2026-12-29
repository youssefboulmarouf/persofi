import { BaseService } from "../utilities/BaseService";
import { BrandJson } from "./BrandJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";
import { activeOnCreate } from "../utilities/activeFlag";
import { refusingTakenName, requireName } from "../utilities/catalogNames";

export class BrandService extends BaseService {
    constructor() {
        super(BrandService.name);
    }

    async get(): Promise<BrandJson[]> {
        this.logger.log(`Get all brands`);
        return (await this.prisma.brand.findMany()).map(BrandJson.from);
    }

    async getById(id: number): Promise<BrandJson> {
        this.logger.log(`Get brand by [id:${id}]`);

        const data = await this.prisma.brand.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Brand with [id:${id}] not found`);

        return BrandJson.from(data);
    }

    async create(brand: BrandJson): Promise<BrandJson> {
        this.logger.log(`Create new brand`, brand);
        const active = activeOnCreate(brand.isActive());
        const name = requireName(brand.getName());

        const data = await refusingTakenName(
            "brand",
            name,
            this.prisma.brand.create({
                data: {
                    name,
                    url: brand.getUrl(),
                    active,
                },
            }),
        );
        return BrandJson.from(data);
    }

    async update(id: number, brand: BrandJson): Promise<BrandJson> {
        this.logger.log(`Update brand with [id=${id}]`);

        BadRequestError.throwIf(id != brand.getId(), `Brand id mismatch`);
        const name = requireName(brand.getName());

        const existingBrand = await this.getById(id);

        this.logger.log(`Update existing brand`, existingBrand);
        this.logger.log(`Brand updated data`, brand);

        return BrandJson.from(
            await refusingTakenName(
                "brand",
                name,
                this.prisma.brand.update({
                    where: { id },
                    data: {
                        name,
                        url: brand.getUrl(),
                        active: brand.isActive(),
                    },
                }),
            ),
        );
    }

    /** Deactivates a brand; nothing else about it changes. */
    async deactivate(id: number): Promise<BrandJson> {
        this.logger.log(`Deactivate brand with [id=${id}]`);

        return runPosting(async (tx) => {
            await tx.brand.updateMany({ where: { id }, data: { active: false } });
            const brand = await tx.brand.findUnique({ where: { id } });
            NotFoundError.throwIf(!brand, `Brand with [id:${id}] not found`);
            return BrandJson.from(brand);
        });
    }

    /** Deletes a brand, unless an item uses it: the database would clear it on that item. */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete brand with [id=${id}]`);

        await runPosting(async (tx) => {
            // Saving an item locks its brand: one under way is waited for and then counted.
            await tx.$queryRaw`SELECT id FROM Brand WHERE id = ${id} FOR UPDATE`;
            const brand = await tx.brand.findUnique({ where: { id } });
            NotFoundError.throwIf(!brand, `Brand with [id:${id}] not found`);
            ConflictError.throwIf(
                (await tx.transactionItem.count({ where: { brandId: id } })) > 0,
                `${brand!.name} is used by transactions, so it can't be ` +
                    "deleted. Deactivate it instead.",
                "BRAND_IN_USE",
            );
            await tx.brand.delete({ where: { id } });
        });
    }
}
