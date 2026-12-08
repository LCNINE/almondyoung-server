import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { OutboundPreparationReader } from '../../fulfillment/outbound-preparation/outbound-preparation.reader';
import type { SalesOrderListFilter } from './sales-order-list-filter';

export function hasPreparationFilter(
  params: SalesOrderListFilter,
): params is SalesOrderListFilter & Required<Pick<SalesOrderListFilter, 'preparationWarehouseId' | 'preparationRow'>> {
  return !!params.preparationWarehouseId && !!params.preparationRow;
}

// 주문내역의 송장 출력 조건(그 줄의 상자에 든 주문만)을 주문 id 로 푼다. 분류는 송장 출력 화면과 같은 리더가 한다
@Injectable()
export class PreparationOrderIdsReader {
  constructor(private readonly moduleRef: ModuleRef) {}

  // 조건이 없으면 undefined
  async resolve(params: SalesOrderListFilter, tx: DbTx): Promise<string[] | undefined> {
    if (!hasPreparationFilter(params)) {
      return undefined;
    }

    // FulfillmentModule 이 SalesOrderModule 을 import 하므로 주입하면 순환이다
    const reader = this.moduleRef.get(OutboundPreparationReader, { strict: false });

    return reader.salesOrderIdsOf(
      params.preparationWarehouseId,
      params.preparationRow,
      {
        orderedFrom: params.preparationOrderedFrom,
        orderedTo: params.preparationOrderedTo,
        channels: params.preparationChannels,
        holders: params.preparationHolders,
        kind: params.preparationKind,
      },
      tx,
      params.preparationShipmentIds,
    );
  }
}
