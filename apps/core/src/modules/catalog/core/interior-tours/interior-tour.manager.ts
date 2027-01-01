import { Inject, Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { OutboundTenant, TenancyConfig } from '@app/tenancy';
import { eq, inArray } from 'drizzle-orm';
import { TenantContextMissingError } from '../../../../platform/tenancy/core-tenant-db-router';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { InteriorTourEntity, InteriorTourInsert } from '../../schema/catalog.schema.types';
import { CategoryInput, planCategorySync } from './category-sync';
import { CreateInteriorTourDto, UpdateInteriorTourDto } from './dto';
import { isInteriorSiteUrl } from './interior-site-url';
import { InteriorTourReader } from './interior-tour.reader';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, pgErrorCode } from './pg-error-code';

const { interiorTours, interiorTourCategories, interiorTourContacts } = pimSchema;

const TEMP_NAME_PREFIX = '__tmp__';

@Injectable()
export class InteriorTourManager {
  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,
    private readonly reader: InteriorTourReader,
    @Inject(OutboundTenant) private readonly tenant: Pick<OutboundTenant, 'tenantId'>,
    private readonly tenancy: TenancyConfig,
  ) {}

  async create(dto: CreateInteriorTourDto, actorId?: string, tx?: DbTransaction): Promise<InteriorTourEntity> {
    return this.db.run(async (trx) => {
      await this.assertCategoryExists(dto.categoryId, trx);
      this.assertSiteUrl(dto.siteUrl);

      const contact = await this.resolveContact(dto.contactId ?? null, trx);
      const minSortOrder = await this.reader.findMinSortOrder(trx);

      const values: InteriorTourInsert = {
        name: dto.name,
        categoryId: dto.categoryId,
        photoFileIds: dto.photoFileIds,
        siteUrl: dto.siteUrl ?? null,
        siteFileName: dto.siteUrl ? (dto.siteFileName ?? null) : null,
        siteSizeBytes: dto.siteUrl ? (dto.siteSizeBytes ?? null) : null,
        ...contact,
        areaBand: dto.areaBand ?? null,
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

      this.assertSiteUrl(dto.siteUrl);

      const contactPatch = dto.contactId === undefined ? {} : await this.resolveContact(dto.contactId, trx);

      const [updated] = await trx
        .update(interiorTours)
        .set({
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
          ...(dto.photoFileIds !== undefined ? { photoFileIds: dto.photoFileIds } : {}),
          ...sitePatch(dto),
          ...contactPatch,
          ...(dto.areaBand !== undefined ? { areaBand: dto.areaBand } : {}),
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

  async createContact(input: ContactInput, tx?: DbTransaction): Promise<string> {
    return this.db.run(async (trx) => {
      const [created] = await trx
        .insert(interiorTourContacts)
        .values({ name: input.name, phone: input.phone, email: input.email ?? null })
        .returning({ id: interiorTourContacts.id })
        .catch(rethrowDuplicatePhone);

      if (!created) {
        throw new Error('Interior tour contact insert returned no row');
      }

      return created.id;
    }, tx);
  }

  async updateContact(id: string, input: ContactInput, tx?: DbTransaction): Promise<void> {
    return this.db.run(async (trx) => {
      const updated = await trx
        .update(interiorTourContacts)
        .set({ name: input.name, phone: input.phone, email: input.email, updatedAt: new Date() })
        .where(eq(interiorTourContacts.id, id))
        .returning({ id: interiorTourContacts.id })
        .catch(rethrowDuplicatePhone);

      if (updated.length === 0) {
        throw new NotFoundError(`Interior tour contact not found: ${id}`);
      }

      // 옛 contact_name·contact_phone 컬럼을 지울 때 이 갱신도 지운다
      await trx
        .update(interiorTours)
        .set({ contactName: input.name, contactPhone: input.phone })
        .where(eq(interiorTours.contactId, id));
    }, tx);
  }

  private async resolveContact(
    contactId: string | null,
    tx: DbTransaction,
  ): Promise<Pick<InteriorTourInsert, 'contactId' | 'contactName' | 'contactPhone'>> {
    if (contactId === null) {
      return { contactId: null, contactName: null, contactPhone: null };
    }

    const contact = await this.reader.findContactById(contactId, tx);

    if (!contact) {
      throw new BadRequestError('상담 연락처를 찾을 수 없습니다.');
    }

    return { contactId: contact.id, contactName: contact.name, contactPhone: contact.phone };
  }

  private assertSiteUrl(siteUrl: string | null | undefined): void {
    if (siteUrl === null || siteUrl === undefined) {
      return;
    }

    const tenantId = this.tenant.tenantId();

    if (!tenantId) {
      throw new TenantContextMissingError();
    }

    const publicBucket = this.tenancy.tenants.find(tenantId)?.publicBucket;

    if (!publicBucket) {
      throw new Error(`Tenant ${tenantId} has no public bucket`);
    }

    if (!isInteriorSiteUrl(siteUrl, publicBucket)) {
      throw new BadRequestError('투어 사이트 주소가 올바르지 않습니다.');
    }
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

function sitePatch(dto: UpdateInteriorTourDto): Partial<InteriorTourInsert> {
  if (dto.siteUrl === undefined) {
    return {};
  }

  if (dto.siteUrl === null) {
    return { siteUrl: null, siteFileName: null, siteSizeBytes: null };
  }

  return { siteUrl: dto.siteUrl, siteFileName: dto.siteFileName ?? null, siteSizeBytes: dto.siteSizeBytes ?? null };
}

type ContactInput = { name: string; phone: string; email?: string | null };

function rethrowMissingCategory(error: unknown): never {
  if (pgErrorCode(error) === PG_FOREIGN_KEY_VIOLATION) {
    throw new BadRequestError('업종을 찾을 수 없습니다.');
  }

  throw error;
}

function rethrowDuplicatePhone(error: unknown): never {
  if (pgErrorCode(error) === PG_UNIQUE_VIOLATION) {
    throw new ConflictError('같은 번호의 연락처가 있습니다.');
  }

  throw error;
}
