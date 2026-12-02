import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { asc, count, eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { ManualOrderVendorCategoryDto } from './manual-order-vendor-categories.dto';

const C = wmsTables.manualOrderVendorCategories;
const V = wmsTables.manualOrderVendors;

@Injectable()
export class ManualOrderVendorCategoriesReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(tx?: DbTx): Promise<ManualOrderVendorCategoryDto[]> {
    return this.dbService.run(
      (trx) =>
        trx
          .select({ id: C.id, name: C.name, vendorCount: count(V.id) })
          .from(C)
          .leftJoin(V, eq(V.categoryId, C.id))
          .groupBy(C.id)
          .orderBy(asc(C.name)),
      tx,
    );
  }
}
