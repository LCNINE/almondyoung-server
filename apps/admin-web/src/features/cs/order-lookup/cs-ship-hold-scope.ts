import { orders } from '@/lib/api/domains/orders';

const retired = new Set(['canceled', 'superseded']);
const shipped = new Set(['shipped', 'in_transit', 'failed', 'delivered']);

export interface CsShipHoldScope {
  fulfillmentOrderCount: number;
  boxCount: number;
  otherOrderNos: string[];
  activeHoldCount: number;
  holds: Array<{ id: string; holdUntil: string | null }>;
  hasUnshipped: boolean;
  hasProgressed: boolean;
  allDraft: boolean;
  blockReason: 'supplier' | 'in_progress' | null;
}

/** Core가 고르는 FO와 활성 상자를 기존 읽기 API로 다시 확인한다. 창을 열 때만 호출한다. */
export async function readCsShipHoldScope(
  shipmentId: string,
  salesOrderId: string
): Promise<CsShipHoldScope> {
  const current = await orders.fulfillmentOrder.getStockHoldCurrent(shipmentId);
  if (
    current.shipmentId !== shipmentId ||
    !Array.isArray(current.orders) ||
    current.orders.length === 0
  ) {
    throw new Error('보류 범위를 확인할 수 없어요.');
  }

  const orderIds = [...new Set(current.orders.map((order) => order.id))];
  const details = await Promise.all(
    orderIds.map((id) => orders.fulfillmentOrder.getOne(id))
  );
  const shipments = await Promise.all(
    orderIds.map((id) => orders.fulfillmentOrder.getShipments(id))
  );
  const boxes = new Map<
    string,
    {
      status: string;
      supplierId: string | null;
      warehouseId: string | null;
      recoveryCode: string | null;
    }
  >();

  for (const group of shipments) {
    for (const box of group) {
      if (retired.has(box.status)) continue;
      boxes.set(box.id, box);
    }
  }

  if (!boxes.has(shipmentId))
    throw new Error('선택한 상자가 바뀌었어요. 다시 확인해 주세요.');

  const active = [...boxes.values()];
  const hasSupplierBox = active.some(
    (box) => box.supplierId !== null || box.warehouseId === null
  );
  const hasProgressed = active.some(
    (box) => box.status !== 'draft' || box.recoveryCode !== null
  );
  const otherOrderNos = [
    ...new Set(
      details
        .filter((order) => order.salesOrderId !== salesOrderId)
        .map((order) => order.displayOrderNo)
        .filter((no): no is string => !!no)
    ),
  ];

  return {
    fulfillmentOrderCount: orderIds.length,
    boxCount: boxes.size,
    otherOrderNos,
    activeHoldCount: current.orders.filter((order) => order.holdUntil !== null)
      .length,
    holds: current.orders.map((order) => ({
      id: order.id,
      holdUntil: order.holdUntil,
    })),
    hasUnshipped: active.some((box) => !shipped.has(box.status)),
    hasProgressed,
    allDraft: !hasSupplierBox && !hasProgressed,
    blockReason: hasSupplierBox
      ? 'supplier'
      : hasProgressed
        ? 'in_progress'
        : null,
  };
}
