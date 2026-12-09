import { cancelActionOf } from '@/lib/api/domains/orders/cancel-request.shape';
import {
  badgeKindOf,
  isDigitalPhase,
  shipmentPhaseLabel,
  type DigitalLinePhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import type {
  OrderWork,
  WorkBox,
  WorkLine,
  WorkTier,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { AllocationTier } from '@/lib/types/dto/fulfillment';
import type { OrderLineRow } from '../hooks/use-order-rows';

export type WorkRow = OrderLineRow & {
  /** 선택·행 키. 나눈 라인은 상자마다 한 행 */
  workKey: string;
  /** 주문자·배송방법 칸을 합치는 단위 = 상자 */
  boxKey: string;
  work: OrderWork | null;
  workLine: WorkLine | null;
  box: WorkBox | null;
  /** 이 상자에 든 판매 수량. 세트가 쪼개져 판매 수량으로 못 나타내면 null */
  boxQuantity: number | null;
  boxAmount: number | null;
  /** 라인이 여러 상자로 나뉘었는가 */
  divided: boolean;
  /** 이 라인이 차지한 줄 수(나뉜 상자 수) */
  lineRowCount: number;
  /** 나뉜 라인의 둘째 이후 줄 */
  repeated: boolean;
  isFirstOfBox: boolean;
  boxRowCount: number;
  // 한 주문이 여러 묶음으로 나뉘었을 때 이 묶음의 번호(1부터). 안 나뉘었으면 null
  boxSeq: number | null;
  zebra: boolean;
};

type Placed = Pick<WorkRow, 'workLine' | 'box' | 'divided'> & {
  row: OrderLineRow;
};

const SHIPPED = new Set(['shipped', 'in_transit', 'failed', 'delivered']);

export const isShippedBox = (box: WorkBox | null) =>
  box !== null && SHIPPED.has(box.status);

/** 상자에 든 판매 수량. 구성 상품이 모두 같은 수량만큼 들어 있을 때만 */
function boxUnits(
  box: WorkBox,
  line: WorkLine | null,
  lineId: string
): number | null {
  const packed = new Map<string, number>();

  for (const entry of box.lines) {
    if (entry.salesOrderLineId === lineId) {
      packed.set(entry.skuId, (packed.get(entry.skuId) ?? 0) + entry.qty);
    }
  }

  const items = line?.items ?? [];

  if (items.length === 0 || packed.size !== items.length) {
    return null;
  }

  const units = new Set(
    items.map((item) => (packed.get(item.skuId) ?? 0) / item.qtyPerUnit)
  );
  const [unit] = units;

  return units.size === 1 && Number.isInteger(unit) && unit > 0 ? unit : null;
}

/** 외부에서 출고를 끝낸 주문. 우리 상자는 열린 채 남아 있다 */
const isExternallyShipped = (row: OrderLineRow) =>
  row.shipmentPhase === 'external_shipped';

function boxAmountOf(row: OrderLineRow, units: number | null): number | null {
  if (units === row.quantity) {
    return row.totalPrice ?? row.unitPrice ?? null;
  }

  return units !== null && row.unitPrice != null ? units * row.unitPrice : null;
}

export function buildWorkRows(
  rows: OrderLineRow[],
  works: ReadonlyMap<string, OrderWork>
): WorkRow[] {
  const byOrder = new Map<string, OrderLineRow[]>();

  for (const row of rows) {
    const list = byOrder.get(row.orderId) ?? [];
    list.push(row);
    byOrder.set(row.orderId, list);
  }

  const result: WorkRow[] = [];
  let orderIndex = 0;

  for (const [orderId, lines] of byOrder) {
    const work = works.get(orderId) ?? null;
    const zebra = orderIndex % 2 === 1;
    orderIndex += 1;

    const placed = lines.flatMap((row): Placed[] => {
      const workLine =
        work?.lines.find((l) => l.salesOrderLineId === row.lineId) ?? null;
      const boxes = (work?.boxes ?? []).filter((box) =>
        box.lines.some((l) => l.salesOrderLineId === row.lineId)
      );

      if (boxes.length === 0) {
        return [{ row, workLine, box: null, divided: false }];
      }

      return boxes.map((box) => ({
        row,
        workLine,
        box,
        divided: boxes.length > 1,
      }));
    });
    const keyOf = (box: WorkBox | null) =>
      `${orderId}:${box?.shipmentId ?? 'none'}`;
    const counts = new Map<string, number>();

    for (const { box } of placed) {
      counts.set(keyOf(box), (counts.get(keyOf(box)) ?? 0) + 1);
    }

    // 주문의 첫 줄이 맨 위에 남게 상자를 처음 나온 순서로 놓는다
    const boxOrder = [...counts.keys()];
    placed.sort(
      (x, y) => boxOrder.indexOf(keyOf(x.box)) - boxOrder.indexOf(keyOf(y.box))
    );

    const lineCounts = new Map<string, number>();

    for (const { row } of placed) {
      lineCounts.set(row.rowId, (lineCounts.get(row.rowId) ?? 0) + 1);
    }

    const seen = new Set<string>();
    const seenLines = new Set<string>();

    for (const { row, workLine, box, divided } of placed) {
      const boxKey = keyOf(box);
      const packed = box ? boxUnits(box, workLine, row.lineId) : null;
      // 나누지 않은 상자는 구성을 못 맞춰도 주문 수량이 곧 이 줄의 수량이다
      const units = packed ?? (divided ? null : row.quantity);
      const isFirstOfBox = !seen.has(boxKey);
      // 나뉜 라인의 둘째 줄부터는 주문·라인 단위 안내를 되풀이하지 않는다
      const repeated = seenLines.has(row.rowId);
      seen.add(boxKey);
      seenLines.add(row.rowId);

      result.push({
        ...row,
        workKey: divided && box ? `${row.rowId}:${box.shipmentId}` : row.rowId,
        boxKey,
        work,
        workLine,
        box,
        boxQuantity: units,
        boxAmount: boxAmountOf(row, units),
        divided,
        lineRowCount: lineCounts.get(row.rowId) ?? 1,
        repeated,
        isFirstOfOrder: row.isFirstOfOrder && !repeated,
        refundAwaitingDecision: row.refundAwaitingDecision && !repeated,
        warehouseCancelPendingQty: repeated ? 0 : row.warehouseCancelPendingQty,
        isFirstOfBox,
        boxRowCount: counts.get(boxKey) ?? 1,
        boxSeq: boxOrder.length > 1 ? boxOrder.indexOf(boxKey) + 1 : null,
        zebra,
      });
    }
  }

  return result.map((row, index) => ({
    ...row,
    rowSeq: result.length - index,
  }));
}

export type RowStateTone =
  | 'ok'
  | 'part'
  | 'no'
  | 'match'
  | 'hold'
  | 'ship'
  | 'muted';
export type RowState = { label: string; tone: RowStateTone };

const DIGITAL_LINE_STATE: Record<DigitalLinePhase, RowState> = {
  download_waiting: { label: '다운로드 대기', tone: 'muted' },
  download_ready: { label: '다운로드 가능', tone: 'ok' },
  downloaded: { label: '다운로드 완료', tone: 'ship' },
  cancelled: { label: '취소', tone: 'muted' },
};

/** 상품 줄 배지 */
export function rowStateOf(row: WorkRow): RowState | null {
  const { box, shipmentPhase } = row;

  if (row.orderStatus === 'cancelled' || shipmentPhase === 'cancelled') {
    return { label: '취소', tone: 'muted' };
  }

  if (!box && row.workLine && row.workLine.canceledQty >= row.quantity) {
    return { label: '취소', tone: 'muted' };
  }

  if (row.digitalPhase) {
    return DIGITAL_LINE_STATE[row.digitalPhase];
  }

  if (isExternallyShipped(row) && !isShippedBox(box)) {
    return { label: shipmentPhaseLabel(shipmentPhase), tone: 'ship' };
  }

  if (!box) {
    if (badgeKindOf(shipmentPhase, row.isMatched) === 'unmatched') {
      return { label: '매칭대기', tone: 'match' };
    }

    if (shipmentPhase === null) {
      return null;
    }

    const shipped = shipmentPhase !== 'preparing';

    return {
      label: shipmentPhaseLabel(shipmentPhase),
      tone: shipped ? 'ship' : 'muted',
    };
  }

  if (box.status === 'delivered') {
    return { label: '배송완료', tone: 'ship' };
  }

  if (isShippedBox(box)) {
    return { label: '배송중', tone: 'ship' };
  }

  if (box.status === 'recovery_required') {
    return { label: '출고확인', tone: 'part' };
  }

  if (box.supplierBox) {
    return { label: '직배송', tone: 'muted' };
  }

  if (box.shipHoldUntil) {
    return { label: '발송보류', tone: 'hold' };
  }

  const mine = box.lines.filter((l) => l.salesOrderLineId === row.lineId);

  if (mine.length > 0 && mine.every((l) => l.allocationTier === 'hold')) {
    return { label: '할당제외', tone: 'hold' };
  }

  if (mine.every((l) => l.reservedQty >= l.qty)) {
    return { label: '출고가능', tone: 'ok' };
  }

  return mine.some((l) => l.reservedQty > 0)
    ? { label: '부분출고', tone: 'part' }
    : { label: '출고불가', tone: 'no' };
}

/** 송장번호 업로드로 올린 송장. 상자에 송장이 있으면 그쪽을 쓴다 */
export const uploadedWaybillsOf = (row: WorkRow) =>
  row.box?.waybill?.trackingNo ? [] : (row.work?.uploadedWaybills ?? []);

export function progressOf(row: WorkRow) {
  const shippedPhase =
    row.shipmentPhase === 'shipping' ||
    row.shipmentPhase === 'delivered' ||
    row.shipmentPhase === 'external_shipped';

  return [
    { label: '매칭작업', done: row.isMatched },
    {
      label: '송장입력',
      done:
        !!row.box?.waybill?.trackingNo || uploadedWaybillsOf(row).length > 0,
    },
    {
      label: '상품발송',
      done:
        row.box && !isExternallyShipped(row)
          ? isShippedBox(row.box)
          : shippedPhase,
    },
  ];
}

/** 상자를 나눌 수 없는 까닭. 나눌 수 있으면 null */
export function splitBlockOf(row: WorkRow): string | null {
  const { box } = row;

  if (row.orderStatus === 'cancelled') {
    return '취소된 주문';
  }

  if (isExternallyShipped(row)) {
    return '외부에서 출고된 주문';
  }

  if (!box) {
    return '아직 상자 없음';
  }

  if (isShippedBox(box)) {
    return '이미 발송된 상자';
  }

  if (box.supplierBox) {
    return '입점사 상자';
  }

  if (box.waybill) {
    return '송장 발행된 상자. 송장 삭제 후 가능';
  }

  if (box.inBatch) {
    return '출고 작업 중인 상자';
  }

  if (box.status !== 'draft') {
    return '출고 확정된 상자';
  }

  return box.totalQty < 2 ? '나눌 수량 없음' : null;
}

/** 받는 분 정보를 고칠 수 없는 까닭. 고칠 수 있으면 null */
export function recipientEditBlockOf(row: WorkRow): string | null {
  const { box } = row;

  if (row.orderStatus === 'cancelled') {
    return '취소된 주문';
  }

  if (isExternallyShipped(row)) {
    return '외부에서 출고된 주문';
  }

  if (!box) {
    return '아직 상자 없음';
  }

  return isShippedBox(box) ? '이미 발송된 상자' : null;
}

/** 이 줄이 재고 할당에서 빠져 있는가 */
export const isHeldRow = (row: WorkRow) => {
  const mine =
    row.box?.lines.filter((l) => l.salesOrderLineId === row.lineId) ?? [];

  return (
    !!row.box &&
    !row.box.supplierBox &&
    !isShippedBox(row.box) &&
    mine.length > 0 &&
    mine.every((l) => l.allocationTier === 'hold')
  );
};

/** 발송보류 중인 상자의 줄인가 */
export const isShipHeldRow = (row: WorkRow) =>
  !!row.box?.shipHoldUntil && !isShippedBox(row.box);

/** 상품발송이 끝난 줄인가 */
export const isSentRow = (row: WorkRow) => progressOf(row)[2].done;

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });
const DAY_MS = 86_400_000;

/** 발송하지 않은 줄이 주문일에서 며칠 지났는가. 보낸 줄·취소한 줄은 0 */
export function delayDaysOf(row: WorkRow, now: Date): number {
  if (isSentRow(row) || rowStateOf(row)?.label === '취소') {
    return 0;
  }

  const day = (at: Date) => Date.parse(KST_DAY.format(at));

  return Math.max(
    0,
    Math.round((day(now) - day(new Date(row.orderDate))) / DAY_MS)
  );
}

export type BulkAction =
  | 'waybill'
  | 'recall'
  | 'hold'
  | 'unhold'
  | 'priority'
  | 'unpriority'
  | 'cancel'
  | 'soldout';

export type BulkTarget =
  | { kind: 'waybill'; waybillId: string; shipmentId: string }
  | {
      kind: 'recall';
      shipmentId: string;
      dispatchAttemptId: string;
      manifestVersion: number;
    }
  | { kind: 'tier'; fulfillmentOrderId: string; tier: AllocationTier }
  | {
      kind: 'cancel';
      salesOrderId: string;
      lines?: { salesOrderLineId: string; quantity: number }[];
    };

export type BulkItem = {
  key: string;
  orderNo: string;
  text: string;
  target: BulkTarget | null;
  blocked: string | null;
};

const TIER_OF: Partial<Record<BulkAction, AllocationTier>> = {
  hold: 'hold',
  unhold: 'normal',
  priority: 'priority',
  unpriority: 'normal',
};

const groupBy = (rows: WorkRow[], keyOf: (row: WorkRow) => string) => {
  const groups = new Map<string, WorkRow[]>();

  for (const row of rows) {
    const list = groups.get(keyOf(row)) ?? [];
    list.push(row);
    groups.set(keyOf(row), list);
  }

  return groups;
};

function rowsText(rows: WorkRow[]): string {
  const [first] = rows;
  const rest = rows.length - 1;

  return rest > 0 ? `${first.productName} 외 ${rest}건` : first.productName;
}

function tiersOf(work: OrderWork | null): WorkTier[] {
  return (work?.lines ?? []).flatMap((l) =>
    l.allocationTier ? [l.allocationTier] : []
  );
}

function tierBlock(
  action: BulkAction,
  first: WorkRow,
  work: OrderWork | null
): string | null {
  if (first.orderStatus === 'cancelled') {
    return '취소된 주문';
  }

  if (isExternallyShipped(first)) {
    return '외부에서 출고된 주문';
  }

  if (!work?.fulfillmentOrderId) {
    return '출고주문 없음';
  }

  const open = work.boxes.filter((box) => !isShippedBox(box));

  if (open.length === 0) {
    return '이미 발송됨';
  }

  const tiers = tiersOf(work);

  if (
    action === 'unhold' &&
    !tiers.some((t) => t === 'hold' || t === 'mixed')
  ) {
    return '할당제외 아님';
  }

  if (
    action === 'unpriority' &&
    !tiers.some((t) => t === 'priority' || t === 'mixed')
  ) {
    return '우선할당 아님';
  }

  return null;
}

function cancelItem(orderId: string, rows: WorkRow[]): BulkItem {
  const [first] = rows;
  const base = { key: orderId, orderNo: first.orderNo, text: rowsText(rows) };
  const blocked = (reason: string): BulkItem => ({
    ...base,
    target: null,
    blocked: reason,
  });

  if (first.orderStatus === 'cancelled') {
    return blocked('취소된 주문');
  }

  const action = cancelActionOf(first);

  if (action.kind === 'seller_center') {
    return blocked(action.label);
  }

  if (action.kind === 'settling') {
    return blocked(action.label);
  }

  const sent = (row: WorkRow) =>
    row.box && !isExternallyShipped(row)
      ? isShippedBox(row.box)
      : row.shipmentPhase !== null &&
        row.shipmentPhase !== 'preparing' &&
        !isDigitalPhase(row.shipmentPhase);

  if (rows.some(sent)) {
    return blocked('이미 발송됨. 반품으로 처리');
  }

  const byLine = groupBy(rows, (row) => row.lineId);

  // 취소 API 는 상자를 고르지 못한다. 한쪽만 고르면 다른 상자에서 빠질 수 있다
  for (const group of byLine.values()) {
    if (group.length < group[0].lineRowCount) {
      return blocked('나뉜 상품은 나뉜 줄을 모두 선택');
    }
  }

  const whole =
    first.lines.length > 0 &&
    first.lines.every((line) => byLine.has(line.id)) &&
    !first.work?.boxes.some(isShippedBox);
  const picked = [...byLine].map(([salesOrderLineId, group]) => ({
    salesOrderLineId,
    quantity: group.every((row) => row.boxQuantity !== null)
      ? group.reduce((sum, row) => sum + (row.boxQuantity ?? 0), 0)
      : group[0].quantity,
  }));

  return {
    ...base,
    blocked: null,
    target: {
      kind: 'cancel',
      salesOrderId: orderId,
      lines: whole ? undefined : picked,
    },
  };
}

/** 고른 줄을 실제 처리 단위(송장·상자·주문)로 묶고 처리할 수 없는 것을 가른다 */
export function bulkItemsOf(action: BulkAction, rows: WorkRow[]): BulkItem[] {
  if (action === 'waybill' || action === 'recall') {
    return [...groupBy(rows, (r) => r.box?.shipmentId ?? r.boxKey)].map(
      ([key, group]) => {
        const [first] = group;
        const { box } = first;
        const base = { key, orderNo: first.orderNo, text: rowsText(group) };
        const mixed = box?.otherOrders ? ' (합포장)' : '';

        if (action === 'waybill') {
          const blocked = !box?.waybill
            ? '송장 없음'
            : isShippedBox(box)
              ? '이미 발송됨'
              : null;

          return {
            ...base,
            text: base.text + mixed,
            blocked,
            target:
              blocked || !box?.waybill
                ? null
                : {
                    kind: 'waybill',
                    waybillId: box.waybill.id,
                    shipmentId: box.shipmentId,
                  },
          };
        }

        const blocked = !box
          ? '상자 없음'
          : !isShippedBox(box)
            ? '발송 전'
            : box.status === 'delivered'
              ? '배송완료'
              : box.supplierBox
                ? '입점사 상자. 출고 상세에서 처리'
                : !box.dispatchAttemptId
                  ? '택배사 접수 등으로 되돌릴 수 없음'
                  : null;

        return {
          ...base,
          text: base.text + mixed,
          blocked,
          target:
            blocked || !box?.dispatchAttemptId
              ? null
              : {
                  kind: 'recall',
                  shipmentId: box.shipmentId,
                  dispatchAttemptId: box.dispatchAttemptId,
                  manifestVersion: box.manifestVersion,
                },
        };
      }
    );
  }

  const orders = [...groupBy(rows, (r) => r.orderId)];

  if (action === 'cancel' || action === 'soldout') {
    return orders.map(([orderId, group]) => cancelItem(orderId, group));
  }

  return orders.map(([key, group]) => {
    const [first] = group;
    const tier = TIER_OF[action];
    const blocked = tierBlock(action, first, first.work);
    const fulfillmentOrderId = first.work?.fulfillmentOrderId;

    return {
      key,
      orderNo: first.orderNo,
      text: `주문 전체 (${first.lines.length}개 상품)`,
      blocked,
      target:
        blocked || !fulfillmentOrderId || !tier
          ? null
          : { kind: 'tier', fulfillmentOrderId, tier },
    };
  });
}
