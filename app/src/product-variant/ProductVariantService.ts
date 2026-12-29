import { BaseService } from "../utilities/BaseService";
import { ProductVariantJson } from "./ProductVariantJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";
import { activeOnCreate } from "../utilities/activeFlag";

export class ProductVariantService extends BaseService {
    constructor() {
        super(ProductVariantService.name);
    }

    async get(): Promise<ProductVariantJson[]> {
        this.logger.log(`Get all product variants`);
        return (await this.prisma.productVariant.findMany()).map(ProductVariantJson.from);
    }

    async getById(id: number): Promise<ProductVariantJson> {
        this.logger.log(`Get product variant by [id:${id}]`);

        const data = await this.prisma.productVariant.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Product variant with [id:${id}] not found`);

        return ProductVariantJson.from(data);
    }

    async getByProductId(productId: number): Promise<ProductVariantJson[]> {
        this.logger.log(`Get product variant by [productId:${productId}]`);

        const data = await this.prisma.productVariant.findMany({
            where: { productId },
        });

        return data.map(ProductVariantJson.from);
    }

    async create(variant: ProductVariantJson): Promise<ProductVariantJson> {
        this.logger.log(`Create new product variant`, variant);
        const active = activeOnCreate(variant.isActive());
        return ProductVariantJson.from(
            await this.refusingRepeats(
                variant,
                this.prisma.productVariant.create({
                    data: {
                        description: variant.getDescription(),
                        active,
                        unitSize: variant.getUnitSize(),
                        unitType: variant.getUnitType(),
                        productId: variant.getProductId(),
                    },
                }),
            ),
        );
    }

    async update(id: number, variant: ProductVariantJson): Promise<ProductVariantJson> {
        this.logger.log(`Update product variant with [id=${id}]`);

        BadRequestError.throwIf(id != variant.getId(), `Product variant id mismatch`);

        const existingVariant = await this.getById(id);

        this.logger.log(`Update existing product variant`, existingVariant);
        this.logger.log(`Product variant updated data`, variant);

        // TODO add logic for ProductVariantBrand
        return ProductVariantJson.from(
            await this.refusingRepeats(
                variant,
                this.prisma.productVariant.update({
                    where: { id },
                    data: {
                        description: variant.getDescription(),
                        active: variant.isActive(),
                        unitSize: variant.getUnitSize(),
                        unitType: variant.getUnitType(),
                        productId: variant.getProductId(),
                    },
                }),
            ),
        );
    }

    /** Deactivates a variant; nothing else about it changes. */
    async deactivate(id: number): Promise<ProductVariantJson> {
        this.logger.log(`Deactivate product variant with [id=${id}]`);

        return runPosting(async (tx) => {
            await tx.productVariant.updateMany({ where: { id }, data: { active: false } });
            const variant = await tx.productVariant.findUnique({ where: { id } });
            NotFoundError.throwIf(!variant, `Product variant with [id:${id}] not found`);
            return ProductVariantJson.from(variant);
        });
    }

    /** Deletes a variant, unless an item uses it: the database would clear it on that item. */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete product variant with [id=${id}]`);

        await runPosting(async (tx) => {
            // Saving an item locks its variant: one under way is waited for and then counted.
            await tx.$queryRaw`SELECT id FROM ProductVariant WHERE id = ${id} FOR UPDATE`;
            const variant = await tx.productVariant.findUnique({ where: { id } });
            NotFoundError.throwIf(!variant, `Product variant with [id:${id}] not found`);
            ConflictError.throwIf(
                (await tx.transactionItem.count({ where: { variantId: id } })) > 0,
                "This variant is used by transactions, so it can't be deleted. " +
                    "Deactivate it instead.",
                "VARIANT_IN_USE",
            );
            await tx.productVariant.delete({ where: { id } });
        });
    }

    /** A product has each size and unit once; says so instead of failing with a 500. */
    private async refusingRepeats<T>(variant: ProductVariantJson, save: Promise<T>): Promise<T> {
        try {
            return await save;
        } catch (error) {
            ConflictError.throwIf(
                (error as { code?: string }).code === "P2002",
                `This product already has a ${variant.getUnitSize()} ${variant.getUnitType()} ` +
                    "variant, active or not. Edit that one instead.",
                "VARIANT_EXISTS",
            );
            throw error;
        }
    }
}
