import type {
  ApartReason,
  OutboundPreparationSummary,
  PlannedShipment,
  PreparationBatchReturn,
  PreparationBucket,
  PreparationLineStock,
  PreparationShipmentDto,
  PreparationShortPickLine,
} from '@/lib/types/dto/fulfillment';
import type { PreparationRecallReturn } from '@/lib/types/dto/preparation-recall';
import { formatDwell } from '@/lib/utils/format-dwell';
import { arrivalSortKey } from './blocked-copy';

export const BUCKET_LABELS: Record<PreparationBucket, string> = {
  ready: '완전출고',
  partial: '부분출고',
  unavailable: '출고불가',
  mergeable: '합칠 주문 있음',
  resume: '이어서 처리',
  needs_info: '정보 부족',
  held: '배정 제외·발송 보류',
};

// all: 완전출고·부분출고·출고불가를 합친 줄
export type PreparationView = PreparationBucket | 'all';

// 이보다 오래 기다린 주문은 눈에 띄게 그린다 — 정체 보드의 계획 대기 기준(1일)과 같은 길이
export const LONG_WAIT_MS = 24 * 60 * 60 * 1000;

export interface OrderAge {
  dateText: string;
  waitText: string;
  long: boolean;
}

// 주문일이 없으면(판매 주문이 없는 상자·옛 응답) null
export function orderAgeOf(
  orderedAt: string | null | undefined,
  now: Date
): OrderAge | null {
  if (!orderedAt) return null;

  const at = new Date(orderedAt);

  if (Number.isNaN(at.getTime())) return null;

  const waited = Math.max(0, now.getTime() - at.getTime());

  return {
    dateText: kstMinuteText(orderedAt),
    waitText: waited < 60_000 ? '방금' : `${formatDwell(waited)} 지남`,
    long: waited > LONG_WAIT_MS,
  };
}

// 한 번에 출고 준비하는 상자 수 상한. 서버 BulkShipmentIdsDto 의 ArrayMaxSize(100) 과 같아야 한다.
export const PREPARATION_BATCH_LIMIT = 100;

// 고른 상자로 할 일이 있는 분류. 출고불가·정보 부족은 고칠 곳으로 보낼 뿐 고를 것이 없다.
export const SELECTABLE_BUCKETS: ReadonlySet<PreparationBucket> = new Set([
  'ready',
  'partial',
  'resume',
  'mergeable',
]);

// 한꺼번에 고를 상자. 결품으로 돌아온 상자는 자리 수량을 확인한 뒤 하나씩 고른다.
export function bulkSelectableShipments(
  shipments: PreparationShipmentDto[]
): PreparationShipmentDto[] {
  // 합칠 주문은 묶음끼리 붙여 보이므로 전체 선택도 보이는 순서로 앞에서부터 담는다
  return mergeGroupedShipments(shipments)
    .filter((shipment) => !shipment.shortPick)
    .slice(0, PREPARATION_BATCH_LIMIT);
}

export function shortPickText(lines: PreparationShortPickLine[]): string {
  return `결품 — ${lines
    .map(
      (line) => `${line.name} ${line.shortQty}개 모자람 (${line.locationCode})`
    )
    .join(', ')}`;
}

const KST_MINUTE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function kstMinuteText(iso: string): string {
  const parts = Object.fromEntries(
    KST_MINUTE.formatToParts(new Date(iso)).map((part) => [
      part.type,
      part.value,
    ])
  );

  return `${parts.month}월 ${parts.day}일 ${parts.hour}:${parts.minute}`;
}

export type ShipmentGroup =
  | 'short_pick'
  | 'batch_return'
  | 'recall_return'
  | 'other';

export function shipmentGroupOf(
  shipment: Pick<
    PreparationShipmentDto,
    'shortPick' | 'batchReturn' | 'recallReturn'
  >
): ShipmentGroup {
  if (shipment.shortPick) {
    return 'short_pick';
  }

  if (shipment.batchReturn) {
    return 'batch_return';
  }

  return shipment.recallReturn ? 'recall_return' : 'other';
}

// 상자 상세로 가 볼 까닭이 있는 행. 고칠 것이 있거나, 송장 오류가 있거나, 배치에서 돌아와
// 무엇을 뺐는지·무엇이 남았는지를 상세의 작업 기록으로 확인하는 상자다.
export function showsShipmentDetailLink(
  bucket: PreparationBucket,
  shipment: Pick<
    PreparationShipmentDto,
    'shortPick' | 'batchReturn' | 'recallReturn' | 'reason'
  >
): boolean {
  if (bucket === 'needs_info') return true;
  if (bucket === 'resume' && shipment.reason) return true;
  return shipmentGroupOf(shipment) !== 'other';
}

// 언제·어느 배치에서·어디서 뺐는지. 사유는 따로 보인다.
export function batchReturnText(batchReturn: PreparationBatchReturn): string {
  return [
    kstMinuteText(batchReturn.exitedAt),
    `${batchReturn.batchNumber}에서 뺌`,
    batchReturn.place,
  ]
    .filter(Boolean)
    .join(' · ');
}

// 배치에서 빠져 돌아온 상자를 이 내역에서 다시 보내려면 무엇을 하면 되는지. 송장 오류처럼
// 서버가 이미 다음 할 일을 적어 준 상자와 결품 상자는 그 안내를 따른다.
export function batchReturnNextStep(
  bucket: PreparationBucket,
  shipment: Pick<PreparationShipmentDto, 'shortPick' | 'batchReturn' | 'reason'>
): string | null {
  if (!shipment.batchReturn || shipment.shortPick || shipment.reason) {
    return null;
  }

  return returnNextStep(bucket, shipment.batchReturn.needsNewWaybill);
}

function returnNextStep(
  bucket: PreparationBucket,
  needsNewWaybill: boolean
): string | null {
  switch (bucket) {
    case 'resume':
      return needsNewWaybill
        ? '이어서 송장 발급을 누르면 새 송장을 받아 다시 배치에 담습니다'
        : '이어서 송장 발급을 누르면 지금 송장으로 다시 배치에 담습니다';
    case 'ready':
      return '송장 발급을 누르면 다시 배치에 담습니다';
    case 'mergeable':
      return '같이 보낼 주문과 합치거나 따로 보내기로 다시 준비합니다';
    case 'partial':
      return '재고 부족 — 있는 것만 먼저 보내기로 나누거나 재고를 채운 뒤 다시 준비합니다';
    case 'unavailable':
      return '재고 부족 — 재고를 채운 뒤 다시 준비합니다';
    default:
      return null;
  }
}

// 언제 되돌렸는지와 되돌린 상품이 지금 어디 재고로 잡혀 있는지. 사유는 따로 보인다.
export function recallReturnText(
  recallReturn: PreparationRecallReturn
): string {
  return `${kstMinuteText(recallReturn.recalledAt)} 출고 되돌림 · 돌려받은 상품은 «출고 재작업존» 재고예요`;
}

// 출고를 되돌린 상자를 다시 보내려면 무엇을 하면 되는지. 주소 수정으로 되돌렸으면 받는 분부터 확인한다.
export function recallNextStep(
  bucket: PreparationBucket,
  shipment: Pick<
    PreparationShipmentDto,
    'shortPick' | 'batchReturn' | 'recallReturn' | 'reason'
  >
): string | null {
  const recall = shipment.recallReturn;

  if (
    !recall ||
    shipment.shortPick ||
    shipment.batchReturn ||
    shipment.reason
  ) {
    return null;
  }

  const step =
    bucket === 'ready' && recall.needsNewWaybill
      ? '송장 발급을 누르면 새 송장을 받아 다시 배치에 담습니다'
      : returnNextStep(bucket, recall.needsNewWaybill);

  if (!step) {
    return null;
  }

  return recall.reasonCode === 'address_correction'
    ? `상자 상세에서 받는 분 주소를 고쳤는지 확인한 뒤 — ${step}`
    : step;
}

export const APART_REASON_LABELS: Record<ApartReason, string> = {
  missing: '누락 재발송',
  damaged: '파손 재발송',
  sample: '샘플',
  service: '서비스',
  exchange: '교환',
};

export function plannedOrderText(
  shipment: Pick<PlannedShipment, 'shipmentId' | 'orderNos'>
): string {
  if (shipment.orderNos.length === 0) {
    return `상자 ${shipment.shipmentId.slice(0, 8)}`;
  }

  return shipment.orderNos.map((no) => `#${no}`).join(', ');
}

type LineQuantity = { qty: number; reservedQty: number };

// «있는 것만 먼저 보내기»는 예약된 만큼을 지금 보낼 상자에 남기고 나머지를 기다릴 상자로 옮긴다.
export function splitQuantities(lines: LineQuantity[]): {
  now: number;
  wait: number;
} {
  return lines.reduce(
    (total, line) => ({
      now: total.now + line.reservedQty,
      wait: total.wait + Math.max(0, line.qty - line.reservedQty),
    }),
    { now: 0, wait: 0 }
  );
}

// 주문보다 잡은 재고가 적은 줄. 옛 응답엔 stock 이 없을 수 있어 수량으로만 가린다
export function isShortLine(line: LineQuantity): boolean {
  return line.qty > line.reservedQty;
}

// 상품명 끝의 옵션 [...] 을 떼어 화면에서 통째로 줄을 넘기게 한다
export function splitOptionName(name: string): {
  base: string;
  option: string | null;
} {
  const match = /^(.*\S)\s*(\[[^\]]*\])$/.exec(name);

  return match
    ? { base: match[1], option: match[2] }
    : { base: name, option: null };
}

// 합포장한 상자(주문이 여럿)는 서버가 «있는 것만 먼저 보내기»를 거절한다
export function isSplittableUnreserved(
  shipment: Pick<PreparationShipmentDto, 'orderNos' | 'orderCount'>
): boolean {
  return (shipment.orderCount ?? shipment.orderNos.length) <= 1;
}

export interface WaitingProduct {
  skuId: string;
  name: string;
  qty: number;
  shipmentIds: string[];
  stock: PreparationLineStock;
}

/** 나누면 기다리게 되는 상품을 상품마다 모은다. 먼저 들어올 상품이 앞이다. 상품 id 를 싣지 않는 옛 응답이면 비운다. */
export function waitingProducts(
  shipments: Pick<PreparationShipmentDto, 'shipmentId' | 'lines'>[],
  today: string
): WaitingProduct[] {
  const products = new Map<string, WaitingProduct>();

  for (const { shipmentId, lines } of shipments) {
    for (const line of lines ?? []) {
      const { wait } = splitQuantities([line]);
      const skuId = line.stock?.skuId;

      if (wait === 0 || !line.stock || !skuId) {
        continue;
      }

      const product = products.get(skuId) ?? {
        skuId,
        name: line.name,
        qty: 0,
        shipmentIds: [],
        stock: line.stock,
      };

      product.qty += wait;

      if (!product.shipmentIds.includes(shipmentId)) {
        product.shipmentIds.push(shipmentId);
      }

      products.set(skuId, product);
    }
  }

  return [...products.values()].sort((a, b) =>
    arrivalSortKey(a.stock, today).localeCompare(arrivalSortKey(b.stock, today))
  );
}

export type PreparationTarget =
  | {
      kind: 'prepare';
      bucket: 'ready' | 'resume' | 'mergeable';
      shipment: PreparationShipmentDto;
    }
  | {
      kind: 'review';
      bucket: PreparationBucket;
      shipment: PreparationShipmentDto;
    }
  | { kind: 'missing' };

const PREPARABLE: ReadonlySet<PreparationBucket> = new Set([
  'ready',
  'resume',
  'mergeable',
]);

function isPreparable(
  bucket: PreparationBucket
): bucket is 'ready' | 'resume' | 'mergeable' {
  return PREPARABLE.has(bucket);
}

// 다른 화면에서 이 상자 송장 발급으로 넘어온 상자가 지금 어느 분류에 있는지 찾는다.
export function locatePreparationTarget(
  summary: OutboundPreparationSummary,
  shipmentId: string
): PreparationTarget {
  for (const entry of summary.buckets) {
    const shipment = entry.shipments.find(
      (candidate) => candidate.shipmentId === shipmentId
    );

    if (shipment) {
      return isPreparable(entry.bucket)
        ? { kind: 'prepare', bucket: entry.bucket, shipment }
        : { kind: 'review', bucket: entry.bucket, shipment };
    }
  }

  return { kind: 'missing' };
}

export function preparationTargetNotice(
  target: PreparationTarget,
  bucketLabel: string,
  canPrepare: boolean
): string | null {
  if (target.kind === 'missing') {
    return '송장 출력 목록에서 이 상자를 찾지 못했습니다. 이미 송장 발급을 시작했거나 목록에 아직 불러오지 않은 상자일 수 있습니다.';
  }

  if (target.kind === 'review') {
    return `이 상자는 ${bucketLabel} 내역에 있어 바로 송장을 발급할 수 없습니다. 내역에서 이 상자만 선택했습니다.`;
  }

  return canPrepare
    ? null
    : '이 상자만 선택했습니다. 피킹 방식을 확인한 뒤 송장 발급을 누르십시오.';
}

// 넘어온 상자를 처리했거나 창고를 바꾸면 주소에서 상자를 지운다. 주소에 창고가 있으면 지금 창고로 맞춘다.
// 창고를 고른 경우에는 같아 보여도 다시 쓴다 — 읽은 주소가 직전 선택을 아직 반영하지 못했을 수 있다.
export function preparationAddress(
  pathname: string,
  search: string,
  warehouseId?: string
): string | null {
  const params = new URLSearchParams(search);
  const before = params.toString();

  params.delete('prepare');

  if (warehouseId && params.has('warehouseId')) {
    params.set('warehouseId', warehouseId);
  }

  const after = params.toString();
  const chosen = !!warehouseId && params.has('warehouseId');

  if (after === before && !chosen) {
    return null;
  }

  return after ? `${pathname}?${after}` : pathname;
}

/** 합칠 주문 있음: 같은 묶음의 상자를 처음 나온 자리에 붙여 놓는다. 묶음이 없는 상자는 제자리 */
export function mergeGroupedShipments<
  T extends { mergeGroup?: { key: string } },
>(shipments: T[]): T[] {
  const order: string[] = [];
  const byKey = new Map<string, T[]>();

  shipments.forEach((shipment, index) => {
    const key = shipment.mergeGroup?.key ?? `\u0000${index}`;
    const group = byKey.get(key);

    if (group) {
      group.push(shipment);
    } else {
      order.push(key);
      byKey.set(key, [shipment]);
    }
  });

  return order.flatMap((key) => byKey.get(key) ?? []);
}

const MERGE_BLOCK_TEXT = {
  waybill: '송장을 이미 뽑았어요',
  batch: '출고 배치 작업 중이에요',
  started: '이미 출고 준비로 넘어갔어요',
} as const;

/** 묶음에 지금 못 합치는 상자가 있으면 그 까닭 한 줄. 합치기 창에서 나머지 상자만 고를 수 있다 */
export function mergeBlockedText(group: {
  canMergeNow: boolean;
  blockers: { orderNos: string[]; reason: keyof typeof MERGE_BLOCK_TEXT }[];
}): string | null {
  if (group.canMergeNow) return null;

  const [first] = group.blockers;

  if (!first) return '일부 상자는 지금 합칠 수 없어요';

  const who = first.orderNos.map((no) => `#${no}`).join(', ');
  const more =
    group.blockers.length > 1 ? ` 외 ${group.blockers.length - 1}상자` : '';

  return `${who}${more} ${MERGE_BLOCK_TEXT[first.reason]} — 나머지 상자만 합칠 수 있어요`;
}

/** 이 상자가 묶음을 막고 있으면 그 까닭 */
export function shipmentMergeBlockText(
  shipment: { orderNos: string[] },
  group: {
    blockers: { orderNos: string[]; reason: keyof typeof MERGE_BLOCK_TEXT }[];
  }
): string | null {
  const blocker = group.blockers.find((entry) =>
    entry.orderNos.some((no) => shipment.orderNos.includes(no))
  );

  return blocker ? MERGE_BLOCK_TEXT[blocker.reason] : null;
}
