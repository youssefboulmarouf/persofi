import { BaseService, DbClient } from "../utilities/BaseService";
import { CategoryJson } from "./CategoryJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";

export class CategoryService extends BaseService {
    constructor() {
        super(CategoryService.name);
    }

    async get(): Promise<CategoryJson[]> {
        this.logger.log(`Get all accounts`);
        return (await this.prisma.category.findMany()).map(CategoryJson.from);
    }

    async getById(id: number): Promise<CategoryJson> {
        this.logger.log(`Get category by [id:${id}]`);

        const data = await this.prisma.category.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Category with [id:${id}] not found`);

        return CategoryJson.from(data);
    }

    async create(category: CategoryJson): Promise<CategoryJson> {
        this.logger.log(`Create new category`, category);

        return CategoryJson.from(
            await this.prisma.category.create({
                data: {
                    name: category.getName(),
                    parentCategoryId: category.getParentCategory(),
                    active: true,
                },
            }),
        );
    }

    async update(id: number, category: CategoryJson): Promise<CategoryJson> {
        this.logger.log(`Update category with [id=${id}]`);
        BadRequestError.throwIf(id != category.getId(), `Category id mismatch`);

        const existingCategory = await this.getById(id);

        this.logger.log(`Update existing category`, existingCategory);
        this.logger.log(`Category updated data`, category);

        return CategoryJson.from(
            await this.prisma.category.update({
                where: { id },
                data: {
                    name: category.getName(),
                    parentCategoryId: category.getParentCategory(),
                    active: category.isActive(),
                },
            }),
        );
    }

    /** Deactivates a category and its subcategories; nothing else about them changes. */
    async deactivate(id: number): Promise<CategoryJson> {
        this.logger.log(`Deactivate category with [id=${id}]`);

        return runPosting(async (tx) => {
            await this.deactivateWithSubcategories(tx, id);
            const category = await tx.category.findUnique({ where: { id } });
            NotFoundError.throwIf(!category, `Category with [id:${id}] not found`);
            return CategoryJson.from(category);
        });
    }

    private async deactivateWithSubcategories(tx: DbClient, id: number): Promise<void> {
        await tx.category.updateMany({
            where: { OR: [{ id }, { parentCategoryId: id }] },
            data: { active: false },
        });
    }

    /**
     * Deletes a category nothing uses. The database would clear a deleted category on the items
     * that have it, so one in use is refused, also when it has subcategories. An unused one with
     * subcategories is deactivated along with them instead.
     */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete category with [id=${id}]`);

        await runPosting(async (tx) => {
            // Saving anything that refers to the category locks its row too: one under way is
            // waited for and then counted, and a later one waits until this is done.
            await tx.$queryRaw`SELECT id FROM Category WHERE id = ${id} FOR UPDATE`;
            const category = await tx.category.findUnique({ where: { id } });
            NotFoundError.throwIf(!category, `Category with [id:${id}] not found`);

            const where = { categoryId: id };
            const uses =
                (await tx.transactionItem.count({ where })) +
                (await tx.product.count({ where })) +
                (await tx.recurringPayment.count({ where }));
            ConflictError.throwIf(
                uses > 0,
                `${category!.name} is used by transactions, products or recurring payments, so ` +
                    "it can't be deleted. Deactivate it instead.",
                "CATEGORY_IN_USE",
            );
            if ((await tx.category.count({ where: { parentCategoryId: id } })) > 0) {
                this.logger.log(`Category with [id=${id}] has subcategories, deactivating them`);
                await this.deactivateWithSubcategories(tx, id);
                return;
            }
            await tx.category.delete({ where: { id } });
        });
    }
}
