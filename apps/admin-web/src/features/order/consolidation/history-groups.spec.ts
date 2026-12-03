import type {
  WorkBox,
  WorkBoxLine,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { WorkRow } from '../history/utils/work-rows';
import { groupHistoryRows, isWholeBox, mergedBoxOf } from './history-groups';

const boxOf = (shipmentId: string, over: Partial<WorkBox> = {}): WorkBox => ({
  shipmentId,
  status: 'draft',
  supplierBox: false,
  manifestVersion: 1,
  otherOrders: false,
  orderIds: [],
  totalQty: 1,
  inBatch: false,
  waybill: null,
  dispatchAttemptId: null,
  lines: [],
  ...over,
});

const boxLine = (
  shipmentLineId: string,
  salesOrderLineId: string,
  qty: number
): WorkBoxLine => ({
  shipmentLineId,
  lineVersion: 1,
  salesOrderLineId,
  skuId: 'sku',
  qty,
  reservedQty: qty,
  allocationTier: null,
});

const row = (
  orderId: string,
  shipmentId: string | null,
  boxPatch: Partial<WorkBox> = {}
): WorkRow => ({
  rowId: `${orderId}-a`,
  rowSeq: 0,
  orderId,
  lineId: 'a',
  lineIndex: 1,
  orderLineCount: 1,
  isFirstOfOrder: true,
  orderNo: orderId,
  channelOrderId: orderId,
  orderDate: '2026-12-01',
  channel: 'medusa',
  cancelRequest: null,
  orderStatus: 'confirmed',
  memoLoaded: true,
  variantId: 'v',
  productName: '상품',
  quantity: 1,
  unitPrice: 100,
  totalPrice: 100,
  warehouseCancelPendingQty: 0,
  isMatched: true,
  isDirect: false,
  shipmentPhase: 'preparing',
  digitalPhase: null,
  lines: [],
  workKey: `${orderId}-a`,
  boxKey: shipmentId ?? orderId,
  work: null,
  workLine: null,
  box: shipmentId === null ? null : boxOf(shipmentId, boxPatch),
  boxQuantity: null,
  boxAmount: null,
  divided: false,
  lineRowCount: 1,
  repeated: false,
  isFirstOfBox: true,
  boxRowCount: 1,
  zebra: false,
});

describe('groupHistoryRows', () => {
  it('같은 상자의 다른 주문 줄을 한 묶음으로 모으고 번갈아 칠한다', () => {
    const rows = [
      row('o1', 'box-a'),
      row('o2', 'box-b'),
      row('o3', 'box-a'),
      row('o4', null),
    ];
    const groups = groupHistoryRows(rows);

    expect(
      groups.map((g) => [
        g.key,
        g.rows.map((r) => r.orderId),
        g.orderCount,
        g.shaded,
      ])
    ).toEqual([
      ['box-a', ['o1', 'o3'], 2, false],
      ['box-b', ['o2'], 1, true],
      ['order:o4', ['o4'], 1, false],
    ]);
  });

  it('같은 상자에 든 주문 줄을 모두 합쳐 상자 하나로 본다', () => {
    const [g] = groupHistoryRows([
      row('o1', 'box-a', { totalQty: 3, lines: [boxLine('sl-1', 'o1-a', 1)] }),
      row('o2', 'box-a', {
        totalQty: 3,
        lines: [boxLine('sl-2', 'o2-a', 2), boxLine('sl-1', 'o1-a', 1)],
      }),
    ]);

    expect(g.box?.lines.map((l) => l.shipmentLineId)).toEqual(['sl-1', 'sl-2']);
    expect(g.box && isWholeBox(g.box)).toBe(true);
  });

  it('상자에 이 쪽에 없는 주문이 있으면 다 모이지 않았다고 본다', () => {
    const [g] = groupHistoryRows([
      row('o1', 'box-a', { totalQty: 3, lines: [boxLine('sl-1', 'o1-a', 1)] }),
      row('o2', 'box-a', { totalQty: 3, lines: [boxLine('sl-2', 'o2-a', 1)] }),
    ]);

    expect(g.box && isWholeBox(g.box)).toBe(false);
  });

  it('상자가 없는 주문은 합칠 상자가 없다', () => {
    const [g] = groupHistoryRows([row('o1', null)]);

    expect(g.box).toBeNull();
  });
});

describe('mergedBoxOf', () => {
  it('줄이 없으면 상자도 없다', () => {
    expect(mergedBoxOf([])).toBeNull();
  });
});
