import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { deliveredParcelsSql } from '../line-quantities/line-quantities.sql';
import type { CustomerReturn } from './customer-return.types';

export type ReceivingWarehouseFacts = {
  supplierBox: boolean;
  supplierDelivered: boolean;
  warehouseDelivered: boolean;
  deliveringWarehouseIds: string[];
};

export async function readReceivingWarehouseFacts(
  trx: DbTx,
  record: Pick<CustomerReturn, 'id' | 'salesOrderId' | 'destinationWarehouseId'>,
): Promise<ReceivingWarehouseFacts> {
  const s = wmsTables.shipments;
  const supplierBoxes = await trx.execute<{ present: number }>(sql`
    select 1 as present
      from ${wmsTables.customerReturnLines} as return_line
      join ${wmsTables.fulfillmentOrderItems} as supplier_foi
        on supplier_foi.sales_order_line_id = return_line.sales_order_line_id::text
      join ${wmsTables.shipmentLines} as return_shipment_line
        on return_shipment_line.fulfillment_order_item_id = supplier_foi.id
      join ${s} as return_box on return_box.id = return_shipment_line.shipment_id
     where return_line.customer_return_id = ${record.id}
       and return_box.supplier_id is not null
       and return_box.status not in ('canceled', 'superseded')
     limit 1
  `);
  const supplierBox = supplierBoxes.length > 0;

  if (supplierBox && !record.destinationWarehouseId) {
    return { supplierBox, supplierDelivered: false, warehouseDelivered: false, deliveringWarehouseIds: [] };
  }

  const returnParcels = await trx.execute<{ supplier_id: string | null; warehouse_id: string | null }>(sql`
    select distinct return_box.supplier_id, return_box.warehouse_id
      from (${deliveredParcelsSql(sql`select ${record.salesOrderId}::uuid`)}) as supplier_parcel
      join ${s} as return_box on return_box.id = supplier_parcel.shipment_id
      join ${wmsTables.fulfillmentOrderItems} as supplier_foi
        on supplier_foi.id = supplier_parcel.fulfillment_order_item_id
      join ${wmsTables.customerReturnLines} as return_line
        on return_line.sales_order_line_id::text = supplier_foi.sales_order_line_id
       and return_line.customer_return_id = ${record.id}
  `);
  const supplierDelivered = returnParcels.some((parcel) => parcel.supplier_id !== null);
  const warehouseDelivered = returnParcels.some((parcel) => parcel.warehouse_id !== null);

  if (supplierBox && (!supplierDelivered || !warehouseDelivered)) {
    return { supplierBox, supplierDelivered, warehouseDelivered, deliveringWarehouseIds: [] };
  }

  const delivering = await trx
    .selectDistinct({ warehouseId: s.warehouseId })
    .from(s)
    .where(
      and(
        isNotNull(s.warehouseId),
        inArray(
          s.id,
          sql`(select delivered_parcel.shipment_id from (${deliveredParcelsSql(sql`select ${record.salesOrderId}::uuid`)}) as delivered_parcel)`,
        ),
      ),
    );

  return {
    supplierBox,
    supplierDelivered,
    warehouseDelivered,
    deliveringWarehouseIds: delivering.flatMap((row) => row.warehouseId ?? []),
  };
}

export function receivingWarehouseRejection(
  record: Pick<CustomerReturn, 'warehouseId' | 'destinationWarehouseId'>,
  facts: ReceivingWarehouseFacts,
  warehouseId: string,
): string | null {
  const otherWarehouse = '이 반품은 다른 창고로 받기로 되어 있습니다.';

  if (facts.supplierBox) {
    if (!record.destinationWarehouseId) {
      return '반품 목적지를 먼저 정해 주세요.';
    }

    if (!facts.supplierDelivered) {
      return '공급처 배송을 확인한 뒤 반품 도착을 등록해 주세요.';
    }

    if (record.destinationWarehouseId !== warehouseId) {
      return otherWarehouse;
    }
  }

  if (record.warehouseId && record.warehouseId !== warehouseId) {
    return otherWarehouse;
  }

  if (facts.supplierBox && !facts.warehouseDelivered) {
    return null;
  }

  if (facts.deliveringWarehouseIds.includes(warehouseId.toLowerCase())) {
    return null;
  }

  return facts.warehouseDelivered ? otherWarehouse : '배송을 확인한 뒤 반품 도착을 등록해 주세요.';
}
