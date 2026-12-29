import { sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { deliveredParcelsSql } from '../line-quantities/line-quantities.sql';
import type { CustomerReturn } from './customer-return.types';

export type ReceivingWarehouseFacts = {
  supplierBox: boolean;
  supplierDelivered: boolean;
  warehouseDelivered: boolean;
  deliveringWarehouseIds: string[];
};

type ReceivingRecord = Pick<CustomerReturn, 'id' | 'salesOrderId'>;

const uuidArray = (ids: string[]) =>
  sql`ARRAY[${sql.join(
    [...new Set(ids)].map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;

/** 반품들의 받을 창고 판정 근거를 한 번에 읽는다. 창고 목록·받을 창고 조회·도착이 모두 이것을 쓴다. */
export async function readReceivingWarehouseFacts(
  trx: DbTx,
  records: readonly ReceivingRecord[],
): Promise<Map<string, ReceivingWarehouseFacts>> {
  if (records.length === 0) {
    return new Map();
  }

  const s = wmsTables.shipments;
  const returnIds = uuidArray(records.map((record) => record.id));
  const deliveredParcels = deliveredParcelsSql(
    sql`select x.id from unnest(${uuidArray(records.map((record) => record.salesOrderId))}) as x(id)`,
  );

  const supplierBoxes = await trx.execute<{ customer_return_id: string }>(sql`
    select distinct return_line.customer_return_id
      from ${wmsTables.customerReturnLines} as return_line
      join ${wmsTables.fulfillmentOrderItems} as supplier_foi
        on supplier_foi.sales_order_line_id = return_line.sales_order_line_id::text
      join ${wmsTables.shipmentLines} as return_shipment_line
        on return_shipment_line.fulfillment_order_item_id = supplier_foi.id
      join ${s} as return_box on return_box.id = return_shipment_line.shipment_id
     where return_line.customer_return_id = any(${returnIds})
       and return_box.supplier_id is not null
       and return_box.status not in ('canceled', 'superseded')
  `);

  const returnParcels = await trx.execute<{
    customer_return_id: string;
    supplier_id: string | null;
    warehouse_id: string | null;
  }>(sql`
    select distinct return_line.customer_return_id, return_box.supplier_id, return_box.warehouse_id
      from (${deliveredParcels}) as supplier_parcel
      join ${s} as return_box on return_box.id = supplier_parcel.shipment_id
      join ${wmsTables.fulfillmentOrderItems} as supplier_foi
        on supplier_foi.id = supplier_parcel.fulfillment_order_item_id
      join ${wmsTables.customerReturnLines} as return_line
        on return_line.sales_order_line_id::text = supplier_foi.sales_order_line_id
     where return_line.customer_return_id = any(${returnIds})
  `);

  const delivering = await trx.execute<{ sales_order_id: string; warehouse_id: string }>(sql`
    select distinct delivered_fo.sales_order_id, delivered_box.warehouse_id
      from (${deliveredParcels}) as delivered_parcel
      join ${s} as delivered_box on delivered_box.id = delivered_parcel.shipment_id
      join ${wmsTables.fulfillmentOrderItems} as delivered_foi
        on delivered_foi.id = delivered_parcel.fulfillment_order_item_id
      join ${wmsTables.fulfillmentOrders} as delivered_fo on delivered_fo.id = delivered_foi.fulfillment_order_id
     where delivered_box.warehouse_id is not null
  `);

  return new Map(
    records.map(({ id, salesOrderId }) => {
      const parcels = returnParcels.filter((parcel) => parcel.customer_return_id === id);

      return [
        id,
        {
          supplierBox: supplierBoxes.some((box) => box.customer_return_id === id),
          supplierDelivered: parcels.some((parcel) => parcel.supplier_id !== null),
          warehouseDelivered: parcels.some((parcel) => parcel.warehouse_id !== null),
          deliveringWarehouseIds: delivering
            .filter((row) => row.sales_order_id === salesOrderId)
            .map((row) => row.warehouse_id),
        },
      ];
    }),
  );
}

export function receivingWarehouseFactsOf(
  facts: Map<string, ReceivingWarehouseFacts>,
  customerReturnId: string,
): ReceivingWarehouseFacts {
  const found = facts.get(customerReturnId);

  if (!found) {
    throw new Error(`No receiving warehouse facts for customer return ${customerReturnId}`);
  }

  return found;
}

export function receivingWarehouseRejection(
  record: Pick<CustomerReturn, 'warehouseId' | 'destinationWarehouseId'>,
  facts: ReceivingWarehouseFacts,
  requestedWarehouseId: string,
): string | null {
  const warehouseId = requestedWarehouseId.toLowerCase();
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

  if (facts.deliveringWarehouseIds.includes(warehouseId)) {
    return null;
  }

  return facts.warehouseDelivered ? otherWarehouse : '배송을 확인한 뒤 반품 도착을 등록해 주세요.';
}
