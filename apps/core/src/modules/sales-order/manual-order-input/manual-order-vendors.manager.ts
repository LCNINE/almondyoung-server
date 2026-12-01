import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { eq, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { isUniqueViolation } from '../services/manual-sales-order';
import { ManualOrderColumnMapping } from './manual-order-input.types';
import {
  CreateManualOrderVendorDto,
  ManualOrderProductMatchInputDto,
  ManualOrderVendorDto,
  UpdateManualOrderVendorDto,
} from './manual-order-vendors.dto';
import { ManualOrderVendorsReader, productSourceKey } from './manual-order-vendors.reader';

const V = wmsTables.manualOrderVendors;
const C = wmsTables.manualOrderVendorCategories;
const PM = wmsTables.manualOrderProductMatches;

@Injectable()
export class ManualOrderVendorsManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: ManualOrderVendorsReader,
  ) {}

  async create(dto: CreateManualOrderVendorDto, tx?: DbTx): Promise<ManualOrderVendorDto> {
    return this.dbService.run(async (trx) => {
      await this.assertCategory(trx, dto.categoryId);

      const [created] = await trx
        .insert(V)
        .values({ ...valuesOf(dto), name: dto.name })
        .onConflictDoNothing({ target: V.name })
        .returning();

      if (!created) {
        throw nameConflict();
      }

      return created;
    }, tx);
  }

  async update(id: string, dto: UpdateManualOrderVendorDto, tx?: DbTx): Promise<ManualOrderVendorDto> {
    return this.dbService.run(async (trx) => {
      await this.assertCategory(trx, dto.categoryId);

      return this.save(id, valuesOf(dto), trx);
    }, tx);
  }

  async saveColumnMapping(
    id: string,
    columnMapping: ManualOrderColumnMapping,
    tx?: DbTx,
  ): Promise<ManualOrderVendorDto> {
    return this.save(id, { columnMapping }, tx);
  }

  async upsertMatches(vendorId: string, items: ManualOrderProductMatchInputDto[], tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      await this.reader.getOrThrow(vendorId, trx);

      // 한 요청에 같은 상품이 두 번 오면 뒤에 온 것이 이긴다
      const unique = new Map(items.map((item) => [productSourceKey(item), item]));

      await trx
        .insert(PM)
        .values(
          [...unique.values()].map(({ sourceName, sourceOption, variantId }) => ({
            vendorId,
            sourceName,
            sourceOption,
            variantId,
          })),
        )
        .onConflictDoUpdate({
          target: [PM.vendorId, PM.sourceName, PM.sourceOption],
          set: { variantId: sql`excluded.variant_id`, updatedAt: new Date() },
        });
    }, tx);
  }

  private async assertCategory(tx: DbTx, categoryId: string | null | undefined): Promise<void> {
    if (!categoryId) {
      return;
    }

    const [category] = await tx.select({ id: C.id }).from(C).where(eq(C.id, categoryId)).for('key share').limit(1);

    if (!category) {
      throw new BadRequestError('판매처 분류를 찾을 수 없습니다. 새로 고친 뒤 다시 골라 주세요.');
    }
  }

  private async save(id: string, values: Partial<typeof V.$inferInsert>, tx?: DbTx): Promise<ManualOrderVendorDto> {
    return this.dbService
      .run(async (trx) => {
        const [updated] = await trx
          .update(V)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(V.id, id))
          .returning();

        if (!updated) {
          throw new NotFoundError('판매처를 찾을 수 없습니다.');
        }

        return updated;
      }, tx)
      .catch((error: unknown) => {
        throw isUniqueViolation(error, 'manual_order_vendors_name_unique') ? nameConflict() : error;
      });
  }
}

function valuesOf(dto: UpdateManualOrderVendorDto) {
  const { name, categoryId, site, siteUrl, code, feeRate, loginId, memo, sortOrder, isActive } = dto;

  return { name, categoryId, site, siteUrl, code, feeRate, loginId, memo, sortOrder, isActive };
}

function nameConflict(): ConflictError {
  return new ConflictError('같은 이름의 판매처가 이미 있습니다.');
}
