import { BaseService } from "../utilities/BaseService";
import { PersonJson } from "./PersonJson";
import NotFoundError from "../utilities/errors/NotFoundError";
import BadRequestError from "../utilities/errors/BadRequestError";
import ConflictError from "../utilities/errors/ConflictError";
import { runPosting } from "../transaction/PostingLocks";
import { activeOnCreate } from "../utilities/activeFlag";
import { requireName } from "../utilities/catalogNames";

export class PersonService extends BaseService {
    constructor() {
        super(PersonService.name);
    }

    async get(): Promise<PersonJson[]> {
        this.logger.log(`Get all persons`);
        return (await this.prisma.person.findMany()).map(PersonJson.from);
    }

    async getById(id: number): Promise<PersonJson> {
        this.logger.log(`Get person by [id:${id}]`);

        const data = await this.prisma.person.findUnique({
            where: { id },
        });

        NotFoundError.throwIf(!data, `Person with [id:${id}] not found`);

        return PersonJson.from(data);
    }

    async create(person: PersonJson): Promise<PersonJson> {
        this.logger.log(`Create new person`, person);
        const active = activeOnCreate(person.isActive());
        const name = requireName(person.getName());

        return PersonJson.from(
            await this.prisma.person.create({
                data: {
                    name,
                    active,
                },
            }),
        );
    }

    async update(id: number, person: PersonJson): Promise<PersonJson> {
        this.logger.log(`Update person with [id=${id}]`);

        BadRequestError.throwIf(id != person.getId(), `Person id mismatch`);
        const name = requireName(person.getName());

        const existingPerson = await this.getById(id);

        this.logger.log(`Update existing person`, existingPerson);
        this.logger.log(`Person updated data`, person);

        return PersonJson.from(
            await this.prisma.person.update({
                where: { id },
                data: {
                    name,
                    active: person.isActive(),
                },
            }),
        );
    }

    /** Deactivates a person; nothing else about them changes. */
    async deactivate(id: number): Promise<PersonJson> {
        this.logger.log(`Deactivate person with [id=${id}]`);

        return runPosting(async (tx) => {
            await tx.person.updateMany({ where: { id }, data: { active: false } });
            const person = await tx.person.findUnique({ where: { id } });
            NotFoundError.throwIf(!person, `Person with [id:${id}] not found`);
            return PersonJson.from(person);
        });
    }

    /**
     * Deletes a person, unless a transaction or recurring payment has them: the database would
     * clear them there.
     */
    async delete(id: number): Promise<void> {
        this.logger.log(`Delete person with [id=${id}]`);

        await runPosting(async (tx) => {
            // Saving a transaction or recurring payment locks its person: one under way is waited
            // for and then counted.
            await tx.$queryRaw`SELECT id FROM Person WHERE id = ${id} FOR UPDATE`;
            const person = await tx.person.findUnique({ where: { id } });
            NotFoundError.throwIf(!person, `Person with [id:${id}] not found`);
            const where = { personId: id };
            const uses =
                (await tx.transaction.count({ where })) +
                (await tx.recurringPayment.count({ where }));
            ConflictError.throwIf(
                uses > 0,
                `${person!.name} is on transactions or recurring payments, so ` +
                    "they can't be deleted. Deactivate them instead.",
                "PERSON_IN_USE",
            );
            await tx.person.delete({ where: { id } });
        });
    }
}
