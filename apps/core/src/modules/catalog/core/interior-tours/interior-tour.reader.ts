import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { and, asc, count, eq, inArray, min, sql, SQL } from 'drizzle-orm';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { InteriorTourEntity } from '../../schema/catalog.schema.types';

export type InteriorTourRow = InteriorTourEntity & { categoryName: string; contactEmail: string | null };

export type InteriorTourCategoryRow = { id: string; name: string; sortOrder: number; tourCount: number };

export type InteriorTourContactRow = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  tourCount: number;
};

const { interiorTours, interiorTourCategories, interiorTourContacts } = pimSchema;

@Injectable()
export class InteriorTourReader {
  constructor(@InjectDb() private readonly db: DbService<PimSchema>) {}

  async findAll(tx?: DbTransaction): Promise<InteriorTourRow[]> {
    return this.db.run((trx) => this.selectRows(trx), tx);
  }

  async findPublished(tx?: DbTransaction): Promise<InteriorTourRow[]> {
    return this.db.run((trx) => this.selectRows(trx, eq(interiorTours.isPublished, true)), tx);
  }

  async findPublishedById(id: string, tx?: DbTransaction): Promise<InteriorTourRow> {
    return this.db.run(async (trx) => {
      const [row] = await this.selectRows(trx, and(eq(interiorTours.id, id), eq(interiorTours.isPublished, true)));

      if (!row) {
        throw new NotFoundError(`Interior tour not found: ${id}`);
      }

      return row;
    }, tx);
  }

  async findById(id: string, tx?: DbTransaction): Promise<InteriorTourRow> {
    return this.db.run(async (trx) => {
      const [row] = await this.selectRows(trx, eq(interiorTours.id, id));

      if (!row) {
        throw new NotFoundError(`Interior tour not found: ${id}`);
      }

      return row;
    }, tx);
  }

  async findEntityById(id: string, tx?: DbTransaction): Promise<InteriorTourEntity> {
    return this.db.run(async (trx) => {
      const [tour] = await trx.select().from(interiorTours).where(eq(interiorTours.id, id)).limit(1);

      if (!tour) {
        throw new NotFoundError(`Interior tour not found: ${id}`);
      }

      return tour;
    }, tx);
  }

  async lockTourIds(tx?: DbTransaction): Promise<string[]> {
    return this.db.run(async (trx) => {
      const rows = await trx
        .select({ id: interiorTours.id })
        .from(interiorTours)
        .orderBy(asc(interiorTours.id))
        .for('update');

      return rows.map((row) => row.id);
    }, tx);
  }

  async findMinSortOrder(tx?: DbTransaction): Promise<number | null> {
    return this.db.run(async (trx) => {
      const [row] = await trx.select({ value: min(interiorTours.sortOrder) }).from(interiorTours);

      return row?.value ?? null;
    }, tx);
  }

  async categoryExists(id: string, tx?: DbTransaction): Promise<boolean> {
    return this.db.run(async (trx) => {
      const [row] = await trx
        .select({ id: interiorTourCategories.id })
        .from(interiorTourCategories)
        .where(eq(interiorTourCategories.id, id))
        .limit(1);

      return row !== undefined;
    }, tx);
  }

  async findContactById(id: string, tx?: DbTransaction): Promise<{ id: string; name: string; phone: string } | null> {
    return this.db.run(async (trx) => {
      const [row] = await trx
        .select({ id: interiorTourContacts.id, name: interiorTourContacts.name, phone: interiorTourContacts.phone })
        .from(interiorTourContacts)
        .where(eq(interiorTourContacts.id, id))
        .limit(1);

      return row ?? null;
    }, tx);
  }

  async findContacts(tx?: DbTransaction): Promise<InteriorTourContactRow[]> {
    return this.db.run(
      (trx) =>
        trx
          .select({
            id: interiorTourContacts.id,
            name: interiorTourContacts.name,
            phone: interiorTourContacts.phone,
            email: interiorTourContacts.email,
            tourCount: sql<number>`count(${interiorTours.id})::int`,
          })
          .from(interiorTourContacts)
          .leftJoin(interiorTours, eq(interiorTours.contactId, interiorTourContacts.id))
          .groupBy(interiorTourContacts.id)
          .orderBy(asc(interiorTourContacts.name), asc(interiorTourContacts.phone)),
      tx,
    );
  }

  async lockCategoryNames(tx?: DbTransaction): Promise<{ id: string; name: string }[]> {
    return this.db.run(
      (trx) =>
        trx
          .select({ id: interiorTourCategories.id, name: interiorTourCategories.name })
          .from(interiorTourCategories)
          .orderBy(asc(interiorTourCategories.id))
          .for('update'),
      tx,
    );
  }

  async countToursByCategory(categoryIds: string[], tx?: DbTransaction): Promise<Map<string, number>> {
    return this.db.run(async (trx) => {
      if (categoryIds.length === 0) {
        return new Map<string, number>();
      }

      const rows = await trx
        .select({ categoryId: interiorTours.categoryId, total: count() })
        .from(interiorTours)
        .where(inArray(interiorTours.categoryId, categoryIds))
        .groupBy(interiorTours.categoryId);

      return new Map(rows.map((row) => [row.categoryId, row.total]));
    }, tx);
  }

  async findCategories(tx?: DbTransaction): Promise<InteriorTourCategoryRow[]> {
    return this.db.run(
      (trx) =>
        trx
          .select({
            id: interiorTourCategories.id,
            name: interiorTourCategories.name,
            sortOrder: interiorTourCategories.sortOrder,
            tourCount: sql<number>`count(${interiorTours.id})::int`,
          })
          .from(interiorTourCategories)
          .leftJoin(interiorTours, eq(interiorTours.categoryId, interiorTourCategories.id))
          .groupBy(interiorTourCategories.id)
          .orderBy(asc(interiorTourCategories.sortOrder), asc(interiorTourCategories.name)),
      tx,
    );
  }

  private async selectRows(trx: DbTransaction, where?: SQL): Promise<InteriorTourRow[]> {
    const rows = await trx
      .select({
        tour: interiorTours,
        categoryName: interiorTourCategories.name,
        contactName: interiorTourContacts.name,
        contactPhone: interiorTourContacts.phone,
        contactEmail: interiorTourContacts.email,
      })
      .from(interiorTours)
      .innerJoin(interiorTourCategories, eq(interiorTourCategories.id, interiorTours.categoryId))
      .leftJoin(interiorTourContacts, eq(interiorTourContacts.id, interiorTours.contactId))
      .where(where)
      .orderBy(asc(interiorTours.sortOrder), asc(interiorTours.createdAt));

    return rows.map((row) => ({
      ...row.tour,
      categoryName: row.categoryName,
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      contactEmail: row.contactEmail,
    }));
  }
}
