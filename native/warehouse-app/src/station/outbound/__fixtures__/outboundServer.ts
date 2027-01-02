/* 스테이션 출고 화면 테스트의 가짜 core — 엔드포인트 모양은 실제와 같고 상태는 메모리에 둔다. 테스트 전용 */
import 'fake-indexeddb/auto';
import {
  ApiError,
  ConflictError,
  NetworkError,
  type ApiClient,
} from '../../../core/data/httpClient';
import type {
  WorkPermissions,
  WorkRuntime,
} from '../../../core/operations/OperationContext';
import { createOperationRunner } from '../../../core/operations/operationRunner';
import { createOperationStore } from '../../../core/operations/operationStore';
import type {
  OutboundBatchSummary,
  ShipmentByWaybill,
  SimpleOutboundState,
  SplitShare,
  WithdrawalRemoval,
} from '../../../domains/outbound/types';
import type { PrintRequest } from '../../../domains/outbound/printRequests';
import type { LabelState } from '../../../domains/outbound/waybillLabel';
import type { BatchPickList } from '../../../domains/outbound/pickList';

type Req = Parameters<ApiClient['request']>[0];

export const WAREHOUSE_ID = 'w-1';

export interface FakeLine {
  id: string;
  skuId: string;
  name: string;
  qty: number;
  barcode: string;
  /** 송장 순서 배정. 박스가 legacy 면 싣지 않는다 */
  locations?: Array<{ code: string; qty: number }>;
}

export interface FakeBox {
  shipmentId: string;
  trackingNo: string;
  batchId: string;
  recipient?: string;
  deliveryNote?: string | null;
  /** 받는 분 가린 주소·연락처와 주문 금액 — 빼면 기본값, null 이면 core 가 모르는 경우 */
  addressMasked?: string | null;
  phoneMasked?: string | null;
  orderAmount?: number | null;
  labelState?: LabelState;
  workItemStatus?: string;
  shipped?: boolean;
  /** PR A 이전 core — 배송메모·줄 버전·배정·결품 버전을 싣지 않는다 */
  legacy?: boolean;
  removals?: WithdrawalRemoval[];
  /** 되돌림 응답에 removedSkuName 을 싣지 않는 옛 core */
  omitRemovedName?: boolean;
  /** 주문 전체 취소로 빠지는 상자 — 다 빼면 다시 준비하지 않는다 */
  canceling?: boolean;
  /** 부분 취소를 기다리는 상자 — 줄마다 취소될 수량(legacy 면 응답에 싣지 않는다) */
  cancelWaiting?: Array<{ shipmentLineId: string; qty: number }>;
  /** 나눈 상자 — legacy 면 응답에 싣지 않는다 */
  split?: SplitShare | null;
  /** 있으면 배치 박스 목록에 주문 번호·택배사·상품 종 수를 싣는다 */
  orderNos?: string[];
  lines: FakeLine[];
}

interface LiveBox extends FakeBox {
  picked: Map<string, number>;
  labelState: LabelState;
  workItemStatus: string;
  shipped: boolean;
  withdrawn: boolean;
  removals: WithdrawalRemoval[];
  lineVersion: number;
}

export interface OutboundServerConfig {
  shortPickOutcome: 'refilled' | 'withdrawing' | 'exited';
  /** fail — 박스 빼기를 거절한다(409) */
  excludeOutcome: 'withdrawing' | 'removed' | 'fail';
  refills: unknown[];
  refillsFail: boolean;
  printRequests: PrintRequest[];
  printRequestsFail: boolean;
  batches: { picking: OutboundBatchSummary[]; created: OutboundBatchSummary[] };
  batchesFail: boolean;
  /** createdFrom 조회 응답. null 이면 진행 중·시작 전 목록을 합쳐 준다 */
  batchesSince: OutboundBatchSummary[] | null;
  batchesSinceFail: boolean;
  /** 배치 박스 송장 상태 조회를 실패시킨다(503) */
  labelStatesFail: boolean;
  /** 응답 전에 기다린다 — 요청 사이의 순서를 테스트가 고른다 */
  beforeReply: ((req: Req) => Promise<void> | void) | null;
  /** 이 상태의 배치 목록만 실패시킨다(503) */
  batchesFailStatus: 'created' | 'picking' | null;
  /** 배치 박스 목록에 작업 상태·송장번호·받는 분을 싣지 않는 옛 core */
  legacyBatchStates: boolean;
  /** 내 되돌림 바구니 조회를 실패시킨다(503) */
  returnBinFail: boolean;
  lookupFail: boolean;
  /** 상자 밖 상품의 이름(바코드별) — 이 상자에 없는 상품을 찍으면 409 에 싣는다. 비어 있으면 옛 core 처럼 싣지 않는다 */
  skuNames: Record<string, string>;
  /** 배치별 피킹 목록 응답. 없는 배치는 404, pickListFail 이면 503 */
  pickLists: Record<string, BatchPickList>;
  pickListFail: boolean;
  /** 있으면 피킹 목록 응답을 이 약속이 풀릴 때까지 붙잡는다 */
  pickListGate: Promise<void> | null;
}

export function batchSummary(
  patch: Partial<OutboundBatchSummary> &
    Pick<OutboundBatchSummary, 'id' | 'batchNumber'>
): OutboundBatchSummary {
  return {
    name: '오전',
    status: 'picking',
    totalItems: 2,
    totalQty: 5,
    startedAt: '2026-10-02T00:00:00.000Z',
    withdrawingItems: 0,
    ...patch,
  };
}

export function createOutboundServer(init: { boxes: FakeBox[] }) {
  const boxes: LiveBox[] = init.boxes.map((box) => ({
    ...box,
    picked: new Map<string, number>(),
    labelState: box.labelState ?? 'current',
    workItemStatus: box.workItemStatus ?? 'queued',
    shipped: box.shipped ?? false,
    withdrawn: false,
    removals: (box.removals ?? []).map((removal) => ({ ...removal })),
    lineVersion: 1,
  }));
  const config: OutboundServerConfig = {
    shortPickOutcome: 'refilled',
    excludeOutcome: 'withdrawing',
    refills: [],
    refillsFail: false,
    printRequests: [],
    printRequestsFail: false,
    batches: { picking: [], created: [] },
    batchesFail: false,
    batchesSince: null,
    batchesSinceFail: false,
    labelStatesFail: false,
    beforeReply: null,
    batchesFailStatus: null,
    legacyBatchStates: false,
    returnBinFail: false,
    lookupFail: false,
    skuNames: {},
    pickLists: {},
    pickListFail: false,
    pickListGate: null,
  };
  /** 내 되돌림 바구니 — 상자에서 꺼낸 상품이 쌓인다 */
  const returnBin: Array<{
    skuId: string;
    skuCode: string;
    skuName: string;
    sourceLocationId: string;
    locationCode: string;
    qty: number;
  }> = [];
  const requests: Req[] = [];
  const scanCalls: string[] = [];
  const scans: Array<{
    key: string;
    shipmentId: string;
    barcode: string;
    quantity: number;
  }> = [];
  const forces: Array<{ shipmentId: string; reason: string }> = [];
  const resets: string[] = [];
  const voids: Array<{ trackingNo: string; warehouseId: string }> = [];
  const recalls: Array<{ trackingNo: string; warehouseId: string }> = [];
  const voidedNos = new Set<string>();
  const waybillReplies = new Map<
    string,
    { trackingNo: string; recipientMasked: string }
  >();
  /** 반영된 결품(멱등 키당 한 번) */
  const shortPicks: Array<{ shipmentId: string; key: string; body: unknown }> =
    [];
  /** 받은 결품 요청 전부(같은 키로 다시 온 것 포함) */
  const shortPickCalls: Array<{ key: string; body: unknown }> = [];
  const shortPickReplies = new Map<string, unknown>();
  let loseShortPick = false;
  let lookupGate: Promise<void> | null = null;
  let listGate: Promise<void> | null = null;
  let shortPickGate: Promise<void> | null = null;
  const excludes: Array<{
    batchId: string;
    shipmentId: string;
    reason: string;
  }> = [];
  const confirmedPrints: string[] = [];
  const applied = new Map<string, SimpleOutboundState>();
  let sendGate: Promise<void> | null = null;
  let writeGate: Promise<void> | null = null;
  let returnBinGate: Promise<void> | null = null;
  let losing = false;
  let offline = false;

  const byTracking = (trackingNo: string) =>
    boxes.find((b) => b.trackingNo === trackingNo);
  const byId = (shipmentId: string) => {
    const box = boxes.find((b) => b.shipmentId === shipmentId);
    if (!box) throw new Error(`unknown shipment ${shipmentId}`);
    return box;
  };
  const pickedOf = (box: LiveBox, lineId: string) =>
    box.picked.get(lineId) ?? 0;
  const active = (box: LiveBox) => !box.shipped && !box.withdrawn;
  const workItemStatusOf = (box: LiveBox) =>
    box.shipped
      ? 'completed'
      : box.withdrawn
        ? 'excluded'
        : box.labelState === 'withdrawing'
          ? 'withdrawing'
          : box.workItemStatus;

  function outState(box: LiveBox): SimpleOutboundState {
    return {
      shipmentId: box.shipmentId,
      workItemStatus: workItemStatusOf(box),
      status: box.shipped ? 'shipped' : 'in_progress',
      dispatchAttemptId: box.shipped ? `d-${box.shipmentId}` : null,
      lines: box.lines.map((l) => ({
        shipmentLineId: l.id,
        skuId: l.skuId,
        qty: l.qty,
        pickedQty: pickedOf(box, l.id),
        inspectedQty: box.shipped ? l.qty : 0,
      })),
    };
  }

  function removalsOf(box: LiveBox): WithdrawalRemoval[] {
    return box.lines
      .filter((l) => pickedOf(box, l.id) > 0)
      .map((l) => {
        const code = l.locations?.[0]?.code ?? 'A-01-1';
        return {
          shipmentLineId: l.id,
          skuId: l.skuId,
          skuCode: l.skuId,
          skuName: l.name,
          sourceLocationId: `loc-${code}`,
          locationCode: code,
          boxQty: pickedOf(box, l.id),
          cartQty: 0,
        };
      });
  }

  function found(box: LiveBox): ShipmentByWaybill {
    return {
      warehouseId: WAREHOUSE_ID,
      shipmentId: box.shipmentId,
      trackingNo: box.trackingNo,
      carrier: 'HANJIN',
      waybillStatus: 'registered',
      shipmentStatus: box.shipped
        ? 'shipped'
        : box.cancelWaiting
          ? 'recovery_required'
          : 'planned',
      ...(box.cancelWaiting && !box.legacy
        ? {
            recoveryCode: 'CANCEL_REPLAN_PENDING',
            pendingCancellation: box.cancelWaiting,
          }
        : {}),
      batchId: active(box) ? box.batchId : null,
      workItemId: active(box) ? `wi-${box.shipmentId}` : null,
      workItemStatus: active(box) ? workItemStatusOf(box) : null,
      recipientMasked: box.recipient ?? '김*영',
      lines: box.lines.map((l) => ({
        shipmentLineId: l.id,
        skuId: l.skuId,
        skuCode: l.skuId,
        skuName: l.name,
        qty: l.qty,
        pickedQty: pickedOf(box, l.id),
        inspectedQty: 0,
        ...(box.legacy
          ? {}
          : {
              barcodes: [l.barcode],
              lineVersion: box.lineVersion,
              allocations: (l.locations ?? []).map((loc) => ({
                sourceLocationId: `loc-${loc.code}`,
                locationCode: loc.code,
                qty: loc.qty,
              })),
            }),
      })),
      labelState: box.withdrawn
        ? 'withdrawn'
        : box.shipped
          ? null
          : box.labelState,
      labelChanges:
        box.labelState === 'reprint_required'
          ? [
              {
                locationCode: 'B-11-1',
                skuId: box.lines[0].skuId,
                name: box.lines[0].name,
                printedQty: 3,
                currentQty: 2,
              },
            ]
          : [],
      labelIssue: null,
      removals:
        active(box) && box.labelState === 'withdrawing' ? box.removals : [],
      exitTo: box.withdrawn ? (box.canceling ? 'canceled' : 'draft') : null,
      ...(box.legacy
        ? {}
        : {
            deliveryNote: box.deliveryNote ?? null,
            recipientAddressMasked:
              box.addressMasked === undefined
                ? '서울 마포구 월드컵북로 ***'
                : box.addressMasked,
            recipientPhoneMasked:
              box.phoneMasked === undefined ? '010-****-1234' : box.phoneMasked,
            orderAmount:
              box.orderAmount === undefined ? 28960 : box.orderAmount,
            split: box.split ?? null,
            shortPickContext: active(box)
              ? {
                  workItemLeaseVersion: 3,
                  sessionId: `ses-${box.batchId}`,
                  sessionVersion: 5,
                  manifestVersion: 2,
                }
              : null,
          }),
    };
  }

  async function scanBox(o: Req, shipmentId: string) {
    const key = o.idempotencyKey ?? '';
    const body = o.body as { barcode: string; quantity: number };
    scanCalls.push(key);
    // 빼기보다 먼저 도착한 스캔은 받는다 — 판정은 도착 순간의 상태로
    const leaving = byId(shipmentId).labelState === 'withdrawing';
    if (sendGate) await sendGate;
    if (leaving && !applied.has(key))
      throw new ConflictError('leaving its batch', 'SHIPMENT_WITHDRAWN');
    if (!applied.has(key)) {
      const box = byId(shipmentId);
      const line = box.lines.find((l) => l.barcode === body.barcode);
      if (!line)
        throw new ConflictError(
          'not in shipment',
          'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT',
          undefined,
          undefined,
          o.path,
          false,
          config.skuNames[body.barcode]
        );
      if (pickedOf(box, line.id) + body.quantity > line.qty)
        throw new ConflictError('overscan', 'SIMPLE_OUTBOUND_OVERSCAN');
      box.picked.set(line.id, pickedOf(box, line.id) + body.quantity);
      box.workItemStatus = 'picking';
      box.lineVersion += 1;
      if (box.lines.every((l) => pickedOf(box, l.id) >= l.qty))
        box.shipped = true;
      scans.push({
        key,
        shipmentId,
        barcode: body.barcode,
        quantity: body.quantity,
      });
      applied.set(key, outState(box));
    }
    if (losing) throw new NetworkError('응답 유실');
    return applied.get(key);
  }

  function forceBox(o: Req, shipmentId: string) {
    const key = o.idempotencyKey ?? '';
    if (!applied.has(key)) {
      const box = byId(shipmentId);
      for (const l of box.lines) box.picked.set(l.id, l.qty);
      box.shipped = true;
      forces.push({
        shipmentId,
        reason: (o.body as { reason: string }).reason,
      });
      applied.set(key, outState(box));
    }
    return applied.get(key);
  }

  function resetBox(o: Req, shipmentId: string) {
    const key = o.idempotencyKey ?? '';
    if (!applied.has(key)) {
      const box = byId(shipmentId);
      if (box.shipped)
        throw new ConflictError('shipped', 'SIMPLE_OUTBOUND_ALREADY_SHIPPED');
      box.picked.clear();
      box.workItemStatus = 'queued';
      resets.push(shipmentId);
      applied.set(key, outState(box));
    }
    return applied.get(key);
  }

  function waybillCommand(o: Req, command: 'void' | 'recall') {
    const key = o.idempotencyKey ?? '';
    const body = o.body as { trackingNo: string; warehouseId: string };
    const replay = waybillReplies.get(key);
    if (replay && replay.trackingNo !== body.trackingNo)
      throw new ConflictError(
        'idempotency key reused',
        'FULFILLMENT_IDEMPOTENCY_MISMATCH'
      );
    if (!replay) {
      const box = byTracking(body.trackingNo);
      if (!box || voidedNos.has(body.trackingNo))
        throw new ApiError(`POST ${o.path} → 404`, 404, 'NOT_FOUND');
      if (command === 'void' && box.shipped)
        throw new ConflictError(
          '이미 발송된 송장이에요. 발송취소를 쓰세요',
          'STATION_WAYBILL_ALREADY_DISPATCHED'
        );
      if (command === 'recall' && !box.shipped)
        throw new ConflictError(
          '발송되지 않은 송장이에요',
          'STATION_WAYBILL_NOT_DISPATCHED'
        );
      if (command === 'recall') box.shipped = false;
      voidedNos.add(body.trackingNo);
      (command === 'void' ? voids : recalls).push({
        trackingNo: body.trackingNo,
        warehouseId: body.warehouseId,
      });
      waybillReplies.set(key, {
        trackingNo: body.trackingNo,
        recipientMasked: box.recipient ?? '김*영',
      });
    }
    return waybillReplies.get(key);
  }

  /** 멱등 키 — core 처럼 같은 키면 저장한 응답을 돌려준다(fulfillment-command.service.ts) */
  async function shortPick(o: Req, shipmentId: string) {
    const key = o.idempotencyKey ?? '';
    shortPickCalls.push({ key, body: o.body });
    if (shortPickGate) await shortPickGate;
    if (!shortPickReplies.has(key))
      shortPickReplies.set(key, applyShortPick(o, shipmentId, key));
    // 서버는 반영했는데 응답을 잃었다
    if (loseShortPick) {
      loseShortPick = false;
      throw new TypeError('Failed to fetch');
    }
    return shortPickReplies.get(key);
  }

  function applyShortPick(o: Req, shipmentId: string, key: string) {
    const box = byId(shipmentId);
    shortPicks.push({ shipmentId, key, body: o.body });
    const outcome = config.shortPickOutcome;
    const lines = (
      o.body as { lines: Array<{ shipmentLineId: string; shortQty: number }> }
    ).lines;
    box.lineVersion += 1;
    if (outcome === 'refilled') box.labelState = 'reprint_required';
    if (outcome === 'withdrawing') {
      box.labelState = 'withdrawing';
      box.removals = removalsOf(box);
    }
    if (outcome === 'exited') box.withdrawn = true;
    return {
      operationId: 'op-short',
      shipmentId,
      workItemId: `wi-${shipmentId}`,
      operationStatus: outcome === 'withdrawing' ? 'pending' : 'completed',
      invoiceOperationId: null,
      outcome,
      refills:
        outcome === 'refilled'
          ? lines.map((l) => ({
              shipmentLineId: l.shipmentLineId,
              skuId:
                box.lines.find((x) => x.id === l.shipmentLineId)?.skuId ?? '',
              sourceLocationId: 'loc-C-07-1',
              locationCode: 'C-07-1',
              qty: l.shortQty,
            }))
          : [],
      shortages: [],
    };
  }

  function excludeBox(o: Req, batchId: string, shipmentId: string) {
    const box = byId(shipmentId);
    if (config.excludeOutcome === 'fail')
      throw new ConflictError(
        'cannot exclude',
        'OUTBOUND_BATCH_SHIPMENT_NOT_REMOVABLE'
      );
    excludes.push({
      batchId,
      shipmentId,
      reason: (o.body as { reason: string }).reason,
    });
    if (config.excludeOutcome === 'withdrawing') {
      box.labelState = 'withdrawing';
      box.removals = removalsOf(box);
      return { operationId: 'op-exclude', workItem: { status: 'withdrawing' } };
    }
    box.withdrawn = true;
    return { operationId: 'op-exclude', workItem: { status: 'excluded' } };
  }

  function removeToBin(o: Req, shipmentId: string) {
    const box = byId(shipmentId);
    if (box.withdrawn)
      throw new ConflictError('not withdrawing', 'SHIPMENT_NOT_WITHDRAWING');
    const line = box.lines.find(
      (l) => l.barcode === (o.body as { barcode: string }).barcode
    );
    const removal =
      line &&
      box.removals.find((r) => r.shipmentLineId === line.id && r.boxQty > 0);
    if (!removal) throw new ConflictError('not pending', 'REMOVAL_NOT_PENDING');
    removal.boxQty -= 1;
    const held = returnBin.find(
      (item) =>
        item.skuId === removal.skuId &&
        item.sourceLocationId === removal.sourceLocationId
    );
    if (held) held.qty += 1;
    else
      returnBin.push({
        skuId: removal.skuId,
        skuCode: removal.skuCode,
        skuName: removal.skuName,
        sourceLocationId: removal.sourceLocationId,
        locationCode: removal.locationCode,
        qty: 1,
      });
    box.removals = box.removals.filter((r) => r.boxQty > 0 || r.cartQty > 0);
    const exited = box.removals.length === 0;
    if (exited) box.withdrawn = true;
    return {
      removedQty: 1,
      ...(box.omitRemovedName ? {} : { removedSkuName: removal.skuName }),
      exited,
      exitTo: exited ? (box.canceling ? 'canceled' : 'draft') : null,
      removals: box.removals,
    };
  }

  async function request<T>(o: Req): Promise<T> {
    if (offline) throw new NetworkError(new TypeError('Failed to fetch'));
    requests.push(o);
    if (config.beforeReply) await config.beforeReply(o);
    const method = o.method ?? 'GET';
    const [path, query = ''] = o.path.split('?');
    const params = new URLSearchParams(query);
    const reply = (value: unknown) => value as T;
    if (method === 'GET' && path === '/shipments/by-waybill') {
      if (lookupGate) await lookupGate;
      if (config.lookupFail) throw new ApiError(`GET ${o.path} → 503`, 503);
      const box = byTracking(params.get('trackingNo') ?? '');
      if (!box) throw new ApiError(`GET ${o.path} → 404`, 404, 'NOT_FOUND');
      return reply(found(box));
    }
    const scan = /^\/shipments\/([^/]+)\/simple-outbound-scans$/.exec(path);
    if (scan) return reply(await scanBox(o, scan[1]));
    const force = /^\/shipments\/([^/]+)\/simple-outbound-forces$/.exec(path);
    if (force) {
      if (writeGate) await writeGate;
      return reply(forceBox(o, force[1]));
    }
    const reset = /^\/shipments\/([^/]+)\/simple-outbound-resets$/.exec(path);
    if (reset) {
      if (writeGate) await writeGate;
      return reply(resetBox(o, reset[1]));
    }
    const waybillCmd = /^\/shipments\/by-waybill\/(void|recall)$/.exec(path);
    if (waybillCmd && method === 'POST') {
      if (writeGate) await writeGate;
      return reply(waybillCommand(o, waybillCmd[1] as 'void' | 'recall'));
    }
    const short = /^\/shipments\/([^/]+)\/short-picks$/.exec(path);
    if (short) return reply(await shortPick(o, short[1]));
    const exclude = /^\/outbound-batches\/([^/]+)\/shipments\/([^/]+)$/.exec(
      path
    );
    if (exclude && method === 'DELETE') {
      if (writeGate) await writeGate;
      return reply(excludeBox(o, exclude[1], exclude[2]));
    }
    const label = /^\/shipments\/([^/]+)\/waybill\/label$/.exec(path);
    if (label) {
      const box = byId(label[1]);
      return reply({
        waybillId: `wb-${box.shipmentId}`,
        trackingNo: box.trackingNo,
        format: 'zpl',
        data: `^XA${box.trackingNo}^XZ`,
        pages: 1,
        fingerprint: `fp-${box.lineVersion}`,
        revision: 2,
      });
    }
    const labelPrint = /^\/shipments\/([^/]+)\/waybill\/label-prints$/.exec(
      path
    );
    if (labelPrint) {
      const box = byId(labelPrint[1]);
      box.labelState = 'current';
      confirmedPrints.push(box.shipmentId);
      return reply({ printedAt: '2026-10-02T05:00:00.000Z' });
    }
    const removal = /^\/shipments\/([^/]+)\/return-bin-removals$/.exec(path);
    if (removal) return reply(removeToBin(o, removal[1]));
    if (path === '/return-bins/mine') {
      if (returnBinGate) await returnBinGate;
      if (config.returnBinFail) throw new ApiError(`GET ${o.path} → 503`, 503);
      return reply({
        id: 'rb-1',
        barcode: 'RB-me',
        warehouseId: params.get('warehouseId'),
        items: returnBin.filter((item) => item.qty > 0),
      });
    }
    if (path === '/waybill-print-requests/open') {
      if (config.printRequestsFail)
        throw new ApiError(`GET ${o.path} → 503`, 503);
      return reply(config.printRequests);
    }
    const printRequest =
      /^\/waybill-print-requests\/([^/]+)\/(start|finish)$/.exec(path);
    if (printRequest) {
      const [, id, action] = printRequest;
      const row = config.printRequests.find((r) => r.id === id);
      const seen = (o.body as { attempts: number }).attempts;
      if (!row)
        throw new ConflictError(
          `WAYBILL_PRINT_REQUEST_CLOSED: ${id} is already printed`,
          'CONFLICT'
        );
      if (row.attempts !== seen)
        throw new ConflictError(
          `WAYBILL_PRINT_REQUEST_CHANGED: ${id} attempts ${row.attempts}, seen ${seen}`,
          'CONFLICT'
        );
      const next = {
        ...row,
        attempts: row.attempts + 1,
        lastAttemptAt: '2026-10-02T05:10:00.000Z',
      };
      config.printRequests =
        action === 'start'
          ? config.printRequests.map((r) => (r.id === id ? next : r))
          : config.printRequests.filter((r) => r.id !== id);
      return reply(action === 'start' ? next : row);
    }
    if (path === '/outbound-refills/pending') {
      if (listGate) await listGate;
      if (config.refillsFail) throw new ApiError(`GET ${o.path} → 503`, 503);
      return reply(config.refills);
    }
    if (method === 'POST' && path === '/picking/v2/starts') {
      // 실제 서버처럼 시작만 하고 아무 박스도 건드리지 않은 배치는 created 목록에 남는다(startedAt 만 찍힌다)
      const { batchId } = o.body as { batchId: string };
      config.batches.created = config.batches.created.map((batch) =>
        batch.id === batchId
          ? { ...batch, startedAt: '2026-10-02T05:00:00.000Z' }
          : batch
      );
      return reply({ state: 'started', batchId, sessionId: `ps-${batchId}` });
    }
    if (path === '/outbound-batches/v2') {
      if (listGate) await listGate;
      if (config.batchesFail) throw new ApiError(`GET ${o.path} → 503`, 503);
      if (params.has('createdFrom')) {
        if (config.batchesSinceFail)
          throw new ApiError(`GET ${o.path} → 503`, 503);
        return reply(
          config.batchesSince ?? [
            ...config.batches.picking,
            ...config.batches.created,
          ]
        );
      }
      if (config.batchesFailStatus === params.get('status'))
        throw new ApiError(`GET ${o.path} → 503`, 503);
      return reply(
        params.get('status') === 'created'
          ? config.batches.created
          : config.batches.picking
      );
    }
    const pickList = /^\/outbound-batches\/([^/]+)\/pick-list$/.exec(path);
    if (pickList) {
      if (config.pickListGate) await config.pickListGate;
      if (config.pickListFail) throw new ApiError(`GET ${o.path} → 503`, 503);
      const found = config.pickLists[pickList[1]];
      if (!found) throw new ApiError(`GET ${o.path} → 404`, 404);
      return reply(found);
    }
    const items = /^\/outbound-batches\/([^/]+)\/work-items$/.exec(path);
    if (items)
      return reply(
        boxes
          .filter((b) => b.batchId === items[1])
          .map((b) => ({
            id: `wi-${b.shipmentId}`,
            shipmentId: b.shipmentId,
            status: workItemStatusOf(b),
          }))
      );
    const states = /^\/outbound-batches\/([^/]+)\/waybill-label-states$/.exec(
      path
    );
    if (states && config.labelStatesFail)
      throw new ApiError(`GET ${o.path} → 503`, 503);
    if (states)
      return reply(
        boxes
          .filter((b) => b.batchId === states[1] && active(b))
          .map((b) => ({
            shipmentId: b.shipmentId,
            workItemId: `wi-${b.shipmentId}`,
            state: b.labelState,
            changes: [],
            issue: null,
            ...(config.legacyBatchStates
              ? {}
              : {
                  workItemStatus: workItemStatusOf(b),
                  trackingNo: b.trackingNo,
                  recipientMasked: b.recipient ?? '김*영',
                  ...(b.orderNos
                    ? {
                        orderNos: b.orderNos,
                        carrier: 'HANJIN',
                        skuKinds: new Set(b.lines.map((l) => l.skuId)).size,
                      }
                    : {}),
                }),
          }))
      );
    throw new Error(`Unexpected request ${method} ${o.path}`);
  }

  return {
    request,
    config,
    requests,
    scanCalls,
    scans,
    forces,
    resets,
    voids,
    recalls,
    shortPicks,
    shortPickCalls,
    excludes,
    confirmedPrints,
    returnBin,
    /** 다음 스캔 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdSends(): () => void {
      let release!: () => void;
      sendGate = new Promise<void>((resolve) => {
        release = () => {
          sendGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 강제출고·박스 빼기 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdWrites(): () => void {
      let release!: () => void;
      writeGate = new Promise<void>((resolve) => {
        release = () => {
          writeGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 내 되돌림 바구니 조회 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdReturnBin(): () => void {
      let release!: () => void;
      returnBinGate = new Promise<void>((resolve) => {
        release = () => {
          returnBinGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 송장 조회 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdLookups(): () => void {
      let release!: () => void;
      lookupGate = new Promise<void>((resolve) => {
        release = () => {
          lookupGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 배치 목록·보충 대기 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdLists(): () => void {
      let release!: () => void;
      listGate = new Promise<void>((resolve) => {
        release = () => {
          listGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 결품 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다 */
    holdShortPicks(): () => void {
      let release!: () => void;
      shortPickGate = new Promise<void>((resolve) => {
        release = () => {
          shortPickGate = null;
          resolve();
        };
      });
      return release;
    },
    /** 다음 결품은 반영하고 응답만 잃는다 */
    loseNextShortPick() {
      loseShortPick = true;
    },
    loseResponses(value: boolean) {
      losing = value;
    },
    /** 응답 없이 실패한다(연결 끊김) — 요청 기록에도 남지 않는다 */
    setOffline(value: boolean) {
      offline = value;
    },
    /** 다른 스테이션이 같은 박스를 찍은 것처럼 */
    pick(trackingNo: string, lineId: string, qty: number) {
      const box = byTracking(trackingNo);
      if (!box) throw new Error(`unknown tracking ${trackingNo}`);
      box.picked.set(lineId, pickedOf(box, lineId) + qty);
      box.lineVersion += 1;
    },
    box: byTracking,
  };
}

export type OutboundServer = ReturnType<typeof createOutboundServer>;

export function createTestRuntime(
  server: Pick<OutboundServer, 'request'>,
  permissions: WorkPermissions = {
    shortPick: true,
    stationForceDispatch: true,
  },
  store = createOperationStore(crypto.randomUUID())
): WorkRuntime {
  const runner = createOperationRunner({
    api: { request: server.request },
    store,
    getScope: async () => 'scope',
    wait: async () => {},
  });
  return {
    store,
    runner,
    getScope: async () => 'scope',
    getCapabilities: async () => ({}),
    getPermissions: async () => permissions,
  };
}
