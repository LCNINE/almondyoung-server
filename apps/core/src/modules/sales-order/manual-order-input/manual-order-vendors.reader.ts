import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { MANUAL_ORDER_SALES_CHANNEL } from '../services/manual-sales-order';
import { manualVendorChannelOrderId } from './manual-order-origin';
import {
  ManualOrderProductMatchDto,
  ManualOrderProductSourceDto,
  ManualOrderVendorDto,
} from './manual-order-vendors.dto';

const V = wmsTables.manualOrderVendors;
const PM = wmsTables.manualOrderProductMatches;
const SO = wmsTables.salesOrders;

@Injectable()
export class ManualOrderVendorsReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(tx?: DbTx): Promise<ManualOrderVendorDto[]> {
    return this.dbService.run((trx) => trx.select().from(V).orderBy(asc(V.sortOrder), asc(V.name), asc(V.id)), tx);
  }

  async getOrThrow(id: string, tx?: DbTx): Promise<ManualOrderVendorDto> {
    return this.dbService.run(async (trx) => {
      const [vendor] = await trx.select().from(V).where(eq(V.id, id)).limit(1);

      if (!vendor) {
        throw new NotFoundError('판매처를 찾을 수 없습니다.');
      }

      return vendor;
    }, tx);
  }

  async findMatches(
    vendorId: string,
    sources: ManualOrderProductSourceDto[],
    tx?: DbTx,
  ): Promise<ManualOrderProductMatchDto[]> {
    return this.dbService.run(async (trx) => {
      await this.getOrThrow(vendorId, trx);

      const rows = await trx
        .select({ sourceName: PM.sourceName, sourceOption: PM.sourceOption, variantId: PM.variantId })
        .from(PM)
        .where(
          and(eq(PM.vendorId, vendorId), inArray(PM.sourceName, [...new Set(sources.map((item) => item.sourceName))])),
        );
      const variantBySource = new Map(rows.map((row) => [productSourceKey(row), row.variantId]));

      return sources.map((source) => ({
        sourceName: source.sourceName,
        sourceOption: source.sourceOption,
        variantId: variantBySource.get(productSourceKey(source)) ?? null,
      }));
    }, tx);
  }

  // 저장할 때와 같은 (채널, 주문번호) 로 찾는다. 취소된 주문의 번호도 다시 쓸 수 없다
  async findExistingOrderNos(vendorId: string, orderNos: string[], tx?: DbTx): Promise<string[]> {
    return this.dbService.run(async (trx) => {
      await this.getOrThrow(vendorId, trx);

      const orderNoById = new Map(
        orderNos.map((orderNo) => [manualVendorChannelOrderId({ vendorId, orderNo }), orderNo]),
      );
      const rows = await trx
        .select({ id: SO.channelOrderId })
        .from(SO)
        .where(
          and(eq(SO.salesChannel, MANUAL_ORDER_SALES_CHANNEL), inArray(SO.channelOrderId, [...orderNoById.keys()])),
        );

      return rows.flatMap((row) => orderNoById.get(row.id) ?? []);
    }, tx);
  }
}

export function productSourceKey(source: { sourceName: string; sourceOption: string }): string {
  return JSON.stringify([source.sourceName, source.sourceOption]);
}
