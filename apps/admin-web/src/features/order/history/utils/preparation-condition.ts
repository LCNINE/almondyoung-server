import type { PreparationKind } from '@/lib/types/dto/fulfillment';
import {
  BUCKET_LABELS,
  type PreparationView,
} from '@/features/order/outbound-preparation/preparation-model';

// 송장 출력 표 한 줄의 상자에 든 주문만 보는 조건. 검색 값은 송장 출력 화면의 것 그대로다
export interface OrderHistoryPreparation {
  warehouseId: string;
  row: PreparationView;
  // 그 줄의 장수. 조건 칸에 보이기만 한다
  count?: number;
  orderedFrom?: string;
  orderedTo?: string;
  channels: string[];
  holders: string[];
  kind?: PreparationKind;
  // 그 줄에서 고른 상자만 볼 때의 상자 id. 없으면 줄 전체다
  shipmentIds?: string[];
}

const ROWS: readonly PreparationView[] = [
  'all',
  ...(Object.keys(BUCKET_LABELS) as PreparationView[]),
];
const KINDS: readonly PreparationKind[] = ['general', 'apart'];
// 서버가 받는 고른 상자 수의 상한
export const PREPARATION_SHIPMENT_LIMIT = 200;
// 서버 검사(class-validator IsUUID)처럼 버전·변형 자리까지 본다. 틀린 값을 보내면 400 이다
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (value: string) => UUID.test(value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const listOf = (raw: string | null): string[] =>
  (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

// 달력에 있는 날만. 서버가 없는 날을 400 으로 거절한다
const dateOf = (raw: string | null): string | undefined =>
  raw !== null &&
  DATE.test(raw) &&
  !Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) &&
  new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) === raw
    ? raw
    : undefined;

type Params = { get(name: string): string | null };

export function preparationFromParams(
  params: Params
): OrderHistoryPreparation | undefined {
  const warehouseId = params.get('boxWarehouse');
  const rawRow = params.get('boxRow');
  const row = ROWS.find((value) => value === rawRow);

  if (!warehouseId || !isUuid(warehouseId) || !row) {
    return undefined;
  }

  const rawCount = params.get('boxCount');
  const count = rawCount ? Number(rawCount) : Number.NaN;
  const kind = params.get('boxKind');
  const shipmentIds = listOf(params.get('boxShipments'))
    .filter(isUuid)
    .slice(0, PREPARATION_SHIPMENT_LIMIT);

  return {
    warehouseId,
    row,
    count: Number.isInteger(count) && count >= 0 ? count : undefined,
    orderedFrom: dateOf(params.get('boxFrom')),
    orderedTo: dateOf(params.get('boxTo')),
    channels: listOf(params.get('boxChannels')),
    holders: listOf(params.get('boxHolders')),
    kind: KINDS.find((value) => value === kind),
    ...(shipmentIds.length > 0 && { shipmentIds }),
  };
}

export function setPreparationParams(
  params: URLSearchParams,
  preparation: OrderHistoryPreparation
): void {
  params.set('boxWarehouse', preparation.warehouseId);
  params.set('boxRow', preparation.row);

  if (preparation.count !== undefined) {
    params.set('boxCount', String(preparation.count));
  }

  if (preparation.orderedFrom) params.set('boxFrom', preparation.orderedFrom);
  if (preparation.orderedTo) params.set('boxTo', preparation.orderedTo);

  if (preparation.channels.length > 0) {
    params.set('boxChannels', preparation.channels.join(','));
  }

  if (preparation.holders.length > 0) {
    params.set('boxHolders', preparation.holders.join(','));
  }

  if (preparation.kind) params.set('boxKind', preparation.kind);

  if (preparation.shipmentIds && preparation.shipmentIds.length > 0) {
    params.set('boxShipments', preparation.shipmentIds.join(','));
  }
}

// 예: 별도인쇄건 완전출고 상자 3장, 부분출고 상자 중 고른 1장
export function preparationText(preparation: OrderHistoryPreparation): string {
  const row =
    preparation.row === 'all' ? '전체' : BUCKET_LABELS[preparation.row];
  const kind = preparation.kind === 'apart' ? '별도인쇄건 ' : '';
  const chosen = preparation.shipmentIds?.length;

  if (chosen) {
    return `${kind}${row} 상자 중 고른 ${chosen.toLocaleString()}장`;
  }

  const count =
    preparation.count === undefined
      ? ''
      : ` ${preparation.count.toLocaleString()}장`;

  return `${kind}${row} 상자${count}`;
}

export function preparationQuery(preparation: OrderHistoryPreparation) {
  return {
    preparationWarehouseId: preparation.warehouseId,
    preparationRow: preparation.row,
    preparationOrderedFrom: preparation.orderedFrom,
    preparationOrderedTo: preparation.orderedTo,
    preparationChannels:
      preparation.channels.length > 0 ? preparation.channels : undefined,
    preparationHolders:
      preparation.holders.length > 0 ? preparation.holders : undefined,
    preparationKind: preparation.kind,
    preparationShipmentIds:
      preparation.shipmentIds && preparation.shipmentIds.length > 0
        ? preparation.shipmentIds
        : undefined,
  };
}
