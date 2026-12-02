import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { ConflictError, NotFoundError } from '@app/shared';
import { eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { isUniqueViolation } from '../services/manual-sales-order';
import { ManualOrderVendorCategoryDto } from './manual-order-vendor-categories.dto';

const C = wmsTables.manualOrderVendorCategories;

@Injectable()
export class ManualOrderVendorCategoriesManager {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async create(name: string, tx?: DbTx): Promise<ManualOrderVendorCategoryDto> {
    return this.dbService.run(async (trx) => {
      const [created] = await trx
        .insert(C)
        .values({ name })
        .onConflictDoNothing({ target: C.name })
        .returning({ id: C.id, name: C.name });

      if (!created) {
        throw nameConflict();
      }

      return { ...created, vendorCount: 0 };
    }, tx);
  }

  async rename(id: string, name: string, tx?: DbTx): Promise<void> {
    await this.dbService
      .run(async (trx) => {
        const updated = await trx
          .update(C)
          .set({ name, updatedAt: new Date() })
          .where(eq(C.id, id))
          .returning({ id: C.id });

        assertFound(updated);
      }, tx)
      .catch((error: unknown) => {
        throw isUniqueViolation(error, 'manual_order_vendor_categories_name_unique') ? nameConflict() : error;
      });
  }

  // 든 판매처는 FK 의 set null 로 미분류가 된다
  async remove(id: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      assertFound(await trx.delete(C).where(eq(C.id, id)).returning({ id: C.id }));
    }, tx);
  }
}

function assertFound(rows: { id: string }[]): void {
  if (rows.length === 0) {
    throw new NotFoundError('판매처 분류를 찾을 수 없습니다.');
  }
}

function nameConflict(): ConflictError {
  return new ConflictError('같은 이름의 판매처 분류가 이미 있습니다.');
}
