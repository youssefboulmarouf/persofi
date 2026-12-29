import { Category } from "@prisma/client";
import { BaseService, DbClient } from "../utilities/BaseService";
import { CategoryJson } from "./CategoryJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";
import { activeOnCreate } from "../utilities/activeFlag";
import {
    isWithin,
    keyOf,
    lockCatalogNames,
    refuseTakenName,
    requireName,
} from "../utilities/catalogNames";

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
        const active = activeOnCreate(category.isActive());

        const name = requireName(category.getName());
        const parentCategoryId = category.getParentCategory();

        return runPosting(async (tx) => {
            const locked = await lockCatalogNames(tx);
            await this.requireParent(tx, parentCategoryId);
            refuseTakenName(await tx.category.findMany(), name, "category");
            const saved = await tx.category.create({
                data: { name, parentCategoryId, active },
            });
            if (!locked) {
                // There was no category to lock, so another first one may have been added too.
                // Locking them all waits for it; if both wait, MySQL stops one of them.
                await tx.$queryRaw`SELECT id FROM Category ORDER BY id FOR UPDATE`;
                const others = await tx.category.findMany({ where: { NOT: { id: saved.id } } });
                refuseTakenName(others, name, "category");
            }
            return CategoryJson.from(saved);
        });
    }

    async update(id: number, category: CategoryJson): Promise<CategoryJson> {
        this.logger.log(`Update category with [id=${id}]`);
        BadRequestError.throwIf(id != category.getId(), `Category id mismatch`);

        const name = requireName(category.getName());
        const parentCategoryId = category.getParentCategory();

        return runPosting(async (tx) => {
            await lockCatalogNames(tx);
            const categories = await tx.category.findMany();
            const existing = categories.find((c) => c.id === id);
            NotFoundError.throwIf(!existing, `Category with [id:${id}] not found`);

            this.logger.log(`Update existing category`, existing);
            this.logger.log(`Category updated data`, category);

            // Only what changes is checked: a repeat or loop from before these rules can still
            // be deactivated, or fixed one step at a time.
            if (keyOf(name) !== keyOf(existing!.name)) {
                refuseTakenName(categories, name, "category");
            }
            if (parentCategoryId !== existing!.parentCategoryId) {
                await this.requireParent(tx, parentCategoryId);
                this.refuseLoop(categories, id, parentCategoryId);
            }
            return CategoryJson.from(
                await tx.category.update({
                    where: { id },
                    data: { name, parentCategoryId, active: category.isActive() },
                }),
            );
        });
    }

    /**
     * The parent must be there before the category is saved: the database accepts a new category
     * whose parent is the id it is about to get. Locked, so it can't be deleted meanwhile.
     */
    private async requireParent(tx: DbClient, parentId: number | null): Promise<void> {
        if (parentId === null) return;
        const rows = Number.isSafeInteger(parentId)
            ? await tx.$queryRaw<{ id: number }[]>`
                  SELECT id FROM Category WHERE id = ${parentId} FOR SHARE
              `
            : [];
        BadRequestError.throwIf(
            rows.length === 0,
            "The parent category doesn't exist. Choose another one.",
            "parentCategoryId",
        );
    }

    private refuseLoop(categories: Category[], id: number, parentId: number | null): void {
        const parentOf = new Map(categories.map((c) => [c.id, c.parentCategoryId]));
        const nameOf = (of: number | null) => categories.find((c) => c.id === of)?.name;
        ConflictError.throwIf(
            isWithin(parentOf, parentId, id),
            parentId === id
                ? "A category can't be its own parent."
                : `${nameOf(id)} can't go under ${nameOf(parentId)}, which is inside it.`,
            "CATEGORY_LOOP",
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
