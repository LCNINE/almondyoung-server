import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { eq, inArray } from 'drizzle-orm';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { InteriorTourEntity, InteriorTourInsert } from '../../schema/catalog.schema.types';
import { CategoryInput, planCategorySync } from './category-sync';
import { CreateInteriorTourDto, UpdateInteriorTourDto } from './dto';
import { InteriorTourReader } from './interior-tour.reader';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, pgErrorCode } from './pg-error-code';

const { interiorTours, interiorTourCategories } = pimSchema;

const TEMP_NAME_PREFIX = '__tmp__';

@Injectable()
export class InteriorTourManager {
  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,
    private readonly reader: InteriorTourReader,
  ) {}

  async create(dto: CreateInteriorTourDto, actorId?: string, tx?: DbTransaction): Promise<InteriorTourEntity> {
    return this.db.run(async (trx) => {
      await this.assertCategoryExists(dto.categoryId, trx);

      const contact = resolveContact(dto.contactName, dto.contactPhone);
      const minSortOrder = await this.reader.findMinSortOrder(trx);

      const values: InteriorTourInsert = {
        name: dto.name,
        categoryId: dto.categoryId,
        photoFileIds: dto.photoFileIds,
        modelFileId: dto.modelFileId ?? null,
        modelFileName: dto.modelFileId ? (dto.modelFileName ?? null) : null,
        modelSizeBytes: dto.modelFileId ? (dto.modelSizeBytes ?? null) : null,
        contactName: contact.name,
        contactPhone: contact.phone,
        isPublished: dto.isPublished ?? true,
        sortOrder: minSortOrder === null ? 0 : minSortOrder - 1,
        createdBy: actorId,
        updatedBy: actorId,
      };

      const [created] = await trx.insert(interiorTours).values(values).returning().catch(rethrowMissingCategory);

      if (!created) {
        throw new Error('Interior tour insert returned no row');
      }

      return created;
    }, tx);
  }

  async update(
    id: string,
    dto: UpdateInteriorTourDto,
    actorId?: string,
    tx?: DbTransaction,
  ): Promise<InteriorTourEntity> {
    return this.db.run(async (trx) => {
      if (dto.categoryId !== undefined) {
        await this.assertCategoryExists(dto.categoryId, trx);
      }

      const contactPatch = await this.resolveContactPatch(id, dto, trx);

      const [updated] = await trx
        .update(interiorTours)
        .set({
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
          ...(dto.photoFileIds !== undefined ? { photoFileIds: dto.photoFileIds } : {}),
          ...modelPatch(dto),
          ...contactPatch,
          ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(eq(interiorTours.id, id))
        .returning()
        .catch(rethrowMissingCategory);

      if (!updated) {
        throw new NotFoundError(`Interior tour not found: ${id}`);
      }

      return updated;
    }, tx);
  }

  async reorder(ids: string[], tx?: DbTransaction): Promise<void> {
    return this.db.run(async (trx) => {
      const current = await this.reader.lockTourIds(trx);
      const requested = new Set(ids);
      const sameSet =
        requested.size === ids.length && ids.length === current.length && current.every((id) => requested.has(id));

      if (!sameSet) {
        throw new BadRequestError('목록이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요.');
      }

      for (const [index, id] of ids.entries()) {
        await trx.update(interiorTours).set({ sortOrder: index }).where(eq(interiorTours.id, id));
      }
    }, tx);
  }

  async remove(id: string, tx?: DbTransaction): Promise<void> {
    return this.db.run(async (trx) => {
      const deleted = await trx
        .delete(interiorTours)
        .where(eq(interiorTours.id, id))
        .returning({ id: interiorTours.id });

      if (deleted.length === 0) {
        throw new NotFoundError(`Interior tour not found: ${id}`);
      }
    }, tx);
  }

  async syncCategories(items: CategoryInput[], knownIds: string[], tx?: DbTransaction): Promise<void> {
    return this.db.run(async (trx) => {
      const existing = await this.reader.lockCategoryNames(trx);

      assertSameIds(
        existing.map((row) => row.id),
        knownIds,
        '업종 목록이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요.',
      );

      const plan = planCategorySync(existing, items);

      await this.assertDeletable(existing, plan.deletes, trx);

      try {
        if (plan.deletes.length > 0) {
          await trx.delete(interiorTourCategories).where(inArray(interiorTourCategories.id, plan.deletes));
        }

        for (const update of plan.updates) {
          await trx
            .update(interiorTourCategories)
            .set({ name: `${TEMP_NAME_PREFIX}${update.id}` })
            .where(eq(interiorTourCategories.id, update.id));
        }

        for (const update of plan.updates) {
          await trx
            .update(interiorTourCategories)
            .set({ name: update.name, sortOrder: update.sortOrder, updatedAt: new Date() })
            .where(eq(interiorTourCategories.id, update.id));
        }

        if (plan.creates.length > 0) {
          await trx.insert(interiorTourCategories).values(plan.creates);
        }
      } catch (error) {
        const code = pgErrorCode(error);

        if (code === PG_UNIQUE_VIOLATION) {
          throw new ConflictError('같은 이름의 업종이 있습니다.');
        }

        if (code === PG_FOREIGN_KEY_VIOLATION) {
          throw new ConflictError('업종에 매장이 있어 지울 수 없습니다.');
        }

        throw error;
      }
    }, tx);
  }

  private async resolveContactPatch(
    id: string,
    dto: UpdateInteriorTourDto,
    tx: DbTransaction,
  ): Promise<Partial<InteriorTourInsert>> {
    if (dto.contactName === undefined && dto.contactPhone === undefined) {
      return {};
    }

    const existing = await this.reader.findEntityById(id, tx);
    const contact = resolveContact(
      dto.contactName === undefined ? existing.contactName : dto.contactName,
      dto.contactPhone === undefined ? existing.contactPhone : dto.contactPhone,
    );

    return {
      ...(dto.contactName !== undefined ? { contactName: contact.name } : {}),
      ...(dto.contactPhone !== undefined ? { contactPhone: contact.phone } : {}),
    };
  }

  private async assertCategoryExists(categoryId: string, tx: DbTransaction): Promise<void> {
    if (!(await this.reader.categoryExists(categoryId, tx))) {
      throw new BadRequestError('업종을 찾을 수 없습니다.');
    }
  }

  private async assertDeletable(
    existing: { id: string; name: string }[],
    deleteIds: string[],
    tx: DbTransaction,
  ): Promise<void> {
    const counts = await this.reader.countToursByCategory(deleteIds, tx);

    for (const category of existing.filter((row) => deleteIds.includes(row.id))) {
      if ((counts.get(category.id) ?? 0) > 0) {
        throw new ConflictError(`"${category.name}" 업종에 매장이 있어 지울 수 없습니다.`);
      }
    }
  }
}

function assertSameIds(current: string[], expected: string[], message: string): void {
  const expectedSet = new Set(expected);
  const same = expectedSet.size === current.length && current.every((id) => expectedSet.has(id));

  if (!same) {
    throw new ConflictError(message);
  }
}

function resolveContact(
  name: string | null | undefined,
  phone: string | null | undefined,
): { name: string | null; phone: string | null } {
  const resolvedName = name?.trim() || null;
  const resolvedPhone = phone?.trim() || null;

  if (resolvedName && !resolvedPhone) {
    throw new BadRequestError('상담 전화번호를 입력하세요.');
  }

  return { name: resolvedName, phone: resolvedPhone };
}

function modelPatch(dto: UpdateInteriorTourDto): Partial<InteriorTourInsert> {
  if (dto.modelFileId === null) {
    return { modelFileId: null, modelFileName: null, modelSizeBytes: null };
  }

  return {
    ...(dto.modelFileId !== undefined ? { modelFileId: dto.modelFileId } : {}),
    ...(dto.modelFileName !== undefined ? { modelFileName: dto.modelFileName } : {}),
    ...(dto.modelSizeBytes !== undefined ? { modelSizeBytes: dto.modelSizeBytes } : {}),
  };
}

function rethrowMissingCategory(error: unknown): never {
  if (pgErrorCode(error) === PG_FOREIGN_KEY_VIOLATION) {
    throw new BadRequestError('업종을 찾을 수 없습니다.');
  }

  throw error;
}
