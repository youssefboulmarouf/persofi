import { BaseService, DbClient } from "../utilities/BaseService";
import { ProductJson } from "./ProductJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";

export class ProductService extends BaseService {
    constructor() {
        super(ProductService.name);
    }

    async get(): Promise<ProductJson[]> {
        this.logger.log(`Get all products`);
        return (await this.prisma.product.findMany()).map(ProductJson.from);
    }

    async getById(id: number): Promise<ProductJson> {
        this.logger.log(`Get product by [id:${id}]`);

        const data = await this.prisma.product.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Product with [id:${id}] not found`);

        return ProductJson.from(data);
    }

    async create(product: ProductJson): Promise<ProductJson> {
        this.logger.log(`Create new product`, product);

        return ProductJson.from(
            await this.prisma.product.create({
                data: {
                    name: product.getName(),
                    categoryId: product.getCategoryId(),
                    active: true,
                },
            }),
        );
    }

    async update(id: number, product: ProductJson): Promise<ProductJson> {
        this.logger.log(`Update product with [id=${id}]`);
        BadRequestError.throwIf(id != product.getId(), `Product id mismatch`);

        const existingProduct = await this.getById(id);

        this.logger.log(`Update existing product`, existingProduct);
        this.logger.log(`Product updated data`, product);

        return runPosting(async (tx) => {
            const saved = await tx.product.update({
                where: { id },
                data: {
                    name: product.getName(),
                    categoryId: product.getCategoryId(),
                    active: product.isActive(),
                },
            });
            if (!saved.active) await this.deactivateWithVariants(tx, id);
            return ProductJson.from(saved);
        });
    }

    /** Deactivates a product and its variants; nothing else about them changes. */
    async deactivate(id: number): Promise<ProductJson> {
        this.logger.log(`Deactivate product with [id=${id}]`);

        return runPosting(async (tx) => {
            await this.deactivateWithVariants(tx, id);
            const product = await tx.product.findUnique({ where: { id } });
            NotFoundError.throwIf(!product, `Product with [id:${id}] not found`);
            return ProductJson.from(product);
        });
    }

    /** The variants the product has now, whatever the client last loaded. */
    private async deactivateWithVariants(tx: DbClient, id: number): Promise<void> {
        await tx.product.updateMany({ where: { id }, data: { active: false } });
        await tx.productVariant.updateMany({ where: { productId: id }, data: { active: false } });
    }

    /** Deletes a product and its variants, all or nothing, unless an item uses one of them. */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete product with [id=${id}]`);

        await runPosting(async (tx) => {
            // The product's lock keeps new variants out. Saving an item locks its variant, so
            // one under way is waited for and then counted.
            await tx.$queryRaw`SELECT id FROM Product WHERE id = ${id} FOR UPDATE`;
            const product = await tx.product.findUnique({ where: { id } });
            NotFoundError.throwIf(!product, `Product with [id:${id}] not found`);
            await tx.$queryRaw`
                SELECT id FROM ProductVariant WHERE productId = ${id} ORDER BY id FOR UPDATE
            `;
            ConflictError.throwIf(
                (await tx.transactionItem.count({ where: { variant: { productId: id } } })) > 0,
                `${product!.name} is used by transactions, so it can't be deleted. ` +
                    "Deactivate it instead.",
                "PRODUCT_IN_USE",
            );
            await tx.productVariant.deleteMany({ where: { productId: id } });
            await tx.product.delete({ where: { id } });
        });
    }
}
