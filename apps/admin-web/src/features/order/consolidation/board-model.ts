import type { ConsolidationOutcome } from '@/features/order/fulfillments/detail/consolidation-result';
import {
  boxNoText,
  freshCommand,
  mergedItems,
  keptAfterFailure,
  needsUnwindSteps,
  progressLabel,
  type PendingCommand,
} from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import {
  getServerDenyMessage,
  parseServerError,
} from '@/lib/api/server-error';
import type {
  ConsolidationBoardGroup,
  ConsolidationBoardShipment,
  CreateShipmentConsolidationRequest,
  ShipmentConsolidationResponse,
} from '@/lib/types/dto/fulfillment';

export const MERGE_REASON_CODE = 'same_address';

export const DEFAULT_MERGE_REASON = '같은 주소 주문을 합침';

export const BOARD_EMPTY_TEXT = '지금 합칠 수 있는 주문이 없어요.';

const DEFAULT_WAREHOUSE_NAME = '부천';

export type BoardRowAction = 'merge' | 'unwind_merge';

export function boardRowAction(group: ConsolidationBoardGroup): BoardRowAction {
  return group.shipments.some(needsUnwindSteps) ? 'unwind_merge' : 'merge';
}

export function isBulkSelectable(group: ConsolidationBoardGroup): boolean {
  return boardRowAction(group) === 'merge' && !group.memoDiffers;
}

export function buildBoardRequest(
  group: ConsolidationBoardGroup,
  reason: string
): CreateShipmentConsolidationRequest {
  return {
    sources: group.shipments.map((shipment) => ({
      shipmentId: shipment.shipmentId,
      expectedManifestVersion: shipment.manifestVersion,
      expectedReservationVersion: shipment.reservationVersion,
    })),
    recipientSourceShipmentId: group.shipments[0].shipmentId,
    reason,
    reasonCode: MERGE_REASON_CODE,
  };
}

export function shipmentBadge(shipment: ConsolidationBoardShipment): {
  label: string;
  tone: 'ok' | 'warn';
} {
  if (!needsUnwindSteps(shipment)) {
    return { label: '바로 합칠 수 있음', tone: 'ok' };
  }

  return { label: progressLabel(shipment), tone: 'warn' };
}

export function defaultWarehouseId(
  warehouses: ReadonlyArray<{ id: string; name: string }>
): string {
  const preferred = warehouses.find((warehouse) =>
    warehouse.name.includes(DEFAULT_WAREHOUSE_NAME)
  );

  return (preferred ?? warehouses[0])?.id ?? '';
}

export type BoardFilters = {
  todayOnly: boolean;
  beforeWaybillOnly: boolean;
};

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

export function filterBoardGroups(
  groups: readonly ConsolidationBoardGroup[],
  filters: BoardFilters,
  now: Date
): ConsolidationBoardGroup[] {
  return groups.filter((group) => {
    if (
      filters.beforeWaybillOnly &&
      group.shipments.some((shipment) => shipment.waybillTrackingNo !== null)
    ) {
      return false;
    }

    if (!filters.todayOnly) {
      return true;
    }

    return group.shipments.some(
      (shipment) =>
        shipment.orderedAt !== null &&
        sameDay(new Date(shipment.orderedAt), now)
    );
  });
}

export function boardFooterText(
  groups: readonly ConsolidationBoardGroup[]
): string {
  const orders = groups.reduce((sum, group) => sum + group.shipments.length, 0);
  const pairsOnly = groups.every((group) => group.shipments.length === 2);

  return `${groups.length}${pairsOnly ? '쌍' : '묶음'} · 주문 ${orders}건`;
}

export function groupOrderNos(group: ConsolidationBoardGroup): string {
  return group.shipments.map(boxNoText).join(', ');
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function boardRecipientView(snapshot: Record<string, unknown>): {
  name: string;
  address: string;
  addressNote: string;
} {
  const road = text(snapshot.roadAddress);
  const detail = text(snapshot.detailAddress);
  const memo = text(snapshot.deliveryNote) || '없음';

  return {
    name: text(snapshot.recipientName) || '-',
    address: [road, detail].filter((part) => part !== '').join(', ') || '-',
    addressNote: detail ? `메모 ${memo}` : `상세주소 없음 · 메모 ${memo}`,
  };
}

export type BulkStatus = 'done' | 'failed' | 'unconfirmed';

export type BulkResult = {
  key: string;
  orderNos: string;
  status: BulkStatus;
  message: string;
  command: PendingCommand;
  // 요청이 받아들여졌을 때만 있다
  outcome: ConsolidationOutcome | null;
  base: BulkBase;
};

type BulkBase = Omit<
  ConsolidationOutcome,
  'targetShipmentId' | 'warehouseId'
> & { warehouseId: string };

export const UNCONFIRMED_MESSAGE = '확인이 필요해요';

type Send = (command: PendingCommand) => Promise<ShipmentConsolidationResponse>;

async function attempt(
  key: string,
  base: BulkBase,
  command: PendingCommand,
  send: Send,
  describeError: (error: unknown) => string
): Promise<BulkResult> {
  const result = { key, orderNos: base.orderNos, command, base };

  try {
    const response = await send(command);
    const completed = response.operationStatus === 'completed';

    return {
      ...result,
      status: 'done',
      message: completed
        ? '합쳤어요.'
        : '요청했어요. 상자 화면에서 다음 할 일을 알려 줘요.',
      outcome: {
        ...base,
        targetShipmentId: completed ? response.targetShipmentId : null,
        warehouseId: response.target?.warehouseId ?? base.warehouseId,
      },
    };
  } catch (error) {
    if (keptAfterFailure(command, error)) {
      return {
        ...result,
        status: 'unconfirmed',
        message: UNCONFIRMED_MESSAGE,
        outcome: null,
      };
    }

    return {
      ...result,
      status: 'failed',
      message: describeError(error),
      outcome: null,
    };
  }
}

export async function runBulkMerge(
  groups: readonly ConsolidationBoardGroup[],
  warehouseId: string,
  send: Send,
  describeError: (error: unknown) => string,
  onProgress?: (done: number, total: number) => void
): Promise<BulkResult[]> {
  const results: BulkResult[] = [];

  for (const [index, group] of groups.entries()) {
    const command = freshCommand(
      buildBoardRequest(group, DEFAULT_MERGE_REASON)
    );

    results.push(
      await attempt(
        group.key,
        {
          orderNos: groupOrderNos(group),
          items: mergedItems(group.shipments),
          progressShipmentId: group.shipments[0].shipmentId,
          warehouseId,
        },
        command,
        send,
        describeError
      )
    );
    onProgress?.(index + 1, groups.length);
  }

  return results;
}

export async function retryUnconfirmed(
  result: BulkResult,
  send: Send,
  describeError: (error: unknown) => string
): Promise<BulkResult> {
  return attempt(result.key, result.base, result.command, send, describeError);
}

export function replaceResult(
  results: readonly BulkResult[],
  next: BulkResult
): BulkResult[] {
  return results.map((result) => (result.key === next.key ? next : result));
}

export function summarizeBulk(results: readonly BulkResult[]): string {
  const count = (status: BulkStatus) =>
    results.filter((result) => result.status === status).length;
  const done = count('done');
  const unconfirmed = count('unconfirmed');
  const failed = count('failed');

  if (done === results.length) {
    return `${results.length}건을 모두 합쳤어요.`;
  }

  const parts = [`${results.length}건 중 ${done}건을 합쳤어요.`];

  if (failed > 0) {
    parts.push(`${failed}건은 실패했어요.`);
  }

  if (unconfirmed > 0) {
    parts.push(`${unconfirmed}건은 결과를 확인해야 해요.`);
  }

  return parts.join(' ');
}

export function unconfirmedKeys(results: readonly BulkResult[]): Set<string> {
  return new Set(
    results
      .filter((result) => result.status === 'unconfirmed')
      .map((result) => result.key)
  );
}

export function pickableForMerge(
  groups: readonly ConsolidationBoardGroup[],
  selected: readonly string[],
  results: readonly BulkResult[]
): ConsolidationBoardGroup[] {
  const held = unconfirmedKeys(results);

  return groups.filter(
    (group) =>
      selected.includes(group.key) &&
      isBulkSelectable(group) &&
      !held.has(group.key)
  );
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function localDateKey(value: Date): string {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function groupsOnDate(
  groups: readonly ConsolidationBoardGroup[],
  orderDate: string
): ConsolidationBoardGroup[] {
  return groups.filter((group) =>
    group.shipments.some(
      (shipment) =>
        shipment.orderedAt !== null &&
        localDateKey(new Date(shipment.orderedAt)) === orderDate
    )
  );
}

export type AutoMergePlan = {
  mergeable: ConsolidationBoardGroup[];
  manual: ConsolidationBoardGroup[];
  heldCount: number;
};

export function planAutoMerge(
  groups: readonly ConsolidationBoardGroup[],
  results: readonly BulkResult[]
): AutoMergePlan {
  const held = unconfirmedKeys(results);
  const selectable = groups.filter(isBulkSelectable);

  return {
    mergeable: selectable.filter((group) => !held.has(group.key)),
    manual: groups.filter((group) => !isBulkSelectable(group)),
    heldCount: selectable.filter((group) => held.has(group.key)).length,
  };
}

function monthDayText(orderDate: string): string {
  const [, month, day] = orderDate.split('-').map(Number);

  return `${month}월 ${day}일`;
}

export function planCountText(plan: AutoMergePlan, orderDate: string): string {
  const date = monthDayText(orderDate);
  const manual = plan.manual.length;

  if (plan.mergeable.length === 0) {
    return manual === 0
      ? `${date} 주문 중 묶을 주문이 없습니다.`
      : `${date} 주문 중 바로 묶을 주문이 없습니다 · 직접 확인 ${manual}묶음`;
  }

  const excluded = [
    plan.heldCount > 0 ? `확인 필요 ${plan.heldCount}묶음` : '',
    manual > 0 ? `직접 확인 ${manual}묶음` : '',
  ].filter((part) => part !== '');
  const head = `${date} 주문이 든 묶음 ${plan.mergeable.length}개를 묶습니다`;

  return excluded.length === 0
    ? head
    : `${head} · ${excluded.join(', ')}은 제외`;
}

const STALE_BOXES_MESSAGE =
  '그사이 다른 작업으로 상자가 바뀌었어요. 묶음발송정리를 다시 눌러 주세요.';

const MERGE_FAILURE_BY_CODE: Record<string, string> = {
  SHIPMENT_STALE_MANIFEST_VERSION: STALE_BOXES_MESSAGE,
  CONSOLIDATION_COMPONENT_CHANGED_RETRY: STALE_BOXES_MESSAGE,
  SHIPMENT_STALE_RESERVATION_VERSION:
    '그사이 재고 확보 상태가 바뀌었어요. 묶음발송정리를 다시 눌러 주세요.',
};

const MERGE_FAILURE_FALLBACK =
  '묶지 못했어요. 새로고침해 상자 상태를 확인한 뒤 다시 눌러 주세요.';

export function mergeFailureMessage(error: unknown): string {
  const parsed = parseServerError(error, MERGE_FAILURE_FALLBACK);
  const known = parsed.code ? MERGE_FAILURE_BY_CODE[parsed.code] : undefined;

  if (known) {
    return known;
  }

  if (/[가-힣]/.test(parsed.message)) {
    return getServerDenyMessage(error, MERGE_FAILURE_FALLBACK);
  }

  return MERGE_FAILURE_FALLBACK;
}
