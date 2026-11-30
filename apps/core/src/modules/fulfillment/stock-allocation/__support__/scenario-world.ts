import { HttpException } from '@nestjs/common';
import { ApplicationException } from '@app/shared';
import { randomUUID } from 'crypto';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../../inventory/schema/inventory.schema';
import { MetricsService } from '../../../inventory/shared/services/metrics.service';
import { ACTIVE_SHIPMENT_STATUSES } from '../../fulfillment-order/fulfillment-order-projection';
import { wireLineCompositionEdit } from '../../line-composition-edit/__support__/line-composition-edit-wiring';
import { LineCompositionEditService } from '../../line-composition-edit/line-composition-edit.service';
import {
  ambientDbService,
  assembleOutbound,
  receiveStock,
  seedHolder,
  seedMatching,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from '../../services/__support__';
import { FulfillmentCommandService } from '../../services/fulfillment-command.service';
import { WaybillManager } from '../../waybill/waybill.manager';
import { WaybillReader } from '../../waybill/waybill.reader';
import { WaybillRepository } from '../../waybill/waybill.repository';
import { wireAllocationTier } from '../../allocation-tier/__support__/allocation-tier-wiring';
import type { AllocationTier } from '../allocate';
import { StockAllocationSettler } from '../allocation-settler';
import { StockKey } from '../allocation-inputs.reader';
import { StockAllocationBusyError } from '../allocation-locks';
import { StockAllocationJudge } from '../stock-allocation.judge';
import { intBetween, shuffled } from './seeded-random';

/**
 * 재고 배정 무작위 시나리오 검사의 세계 — 창고 하나·SKU 셋에 주문 몇 개를 얹고 «맞는 상태»에서 출발한다.
 * 세계의 상자는 전부 이 창고의 상자다(창고를 시나리오마다 새로 만든다) — 동작과 확인은 창고로 자기 것을 고른다.
 */

export const SCENARIO_RECIPIENT = {
  recipientName: '시나리오 수령인',
  phone: '010-1111-2222',
  postalCode: '01234',
  roadAddress: '서울 시나리오로 1',
  detailAddress: '101',
};

/** 발견 시각의 기준. 초기 주문은 여기서 한 시간 간격의 칸을 섞어 받는다 */
const DISCOVERY_BASE = Date.parse('2026-01-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;

export interface ScenarioOrder {
  salesOrderId: string;
  /** core 가 이 주문을 발견한 시각(`sales_orders.created_at`) — 함수가 보는 순서 */
  discoveredAt: Date;
}

/** 한 트랜잭션(또는 savepoint) 위에 조립한 실제 서비스 */
export interface BoundServices {
  logistics: Wired;
  outbound: ReturnType<typeof assembleOutbound>;
  compositionEdit: LineCompositionEditService;
  /** 송장 없이 배치에도 없는 planned 상자를 draft 로 돌리는 길(`returnIdleToDraft`)이 여기 있다 */
  waybillManager: WaybillManager;
  settler: StockAllocationSettler;
  judge: StockAllocationJudge;
  /** 순위 명령 — 미리보기(reader)와 적용(manager) */
  allocationTier: ReturnType<typeof wireAllocationTier>;
}

export interface ScenarioServices {
  /**
   * 주어진 트랜잭션 위에 서비스를 조립한다. 동작은 savepoint 마다 새로 조립한다 — 서비스가 `dbService.db` 를 직접 쓰는 곳이
   * 있어도 그 savepoint 를 벗어나지 않게.
   */
  on(tx: DbTx): BoundServices;
}

export interface ScenarioWorld {
  warehouseId: string;
  locationId: string;
  holderId: string;
  /** 세 SKU 가 함께 쓰는 배송 프로필 — 계획(plan)이 요구한다 */
  profileId: string;
  skuIds: string[];
  /** SKU → 바코드. 단순출고 스캔이 쓴다 */
  barcodes: Record<string, string>;
  orders: ScenarioOrder[];
  /**
   * 상자마다 처음 본 순서. id 는 난수라 id 로 줄 세우면 같은 씨앗이 같은 상자를 고르지 않는다 —
   * 실패한 씨앗·걸음을 다시 돌려 같은 길을 밟게 `loadBoxes` 가 이 순서로 돌려준다.
   */
  boxOrdinals: Map<string, number>;
  actor: { id: string; roles: string[] };
  services: ScenarioServices;
}

export function servicesOn(tx: DbTx): BoundServices {
  const dbService = ambientDbService(tx);
  const logistics = wireLogistics(dbService, 'v2');
  // 이 길(returnIdleToDraft)은 carrier 발급기·설정을 쓰지 않는다 — assembleOutbound 의 WaybillManager 와 같은 배선
  const waybillManager = new WaybillManager(
    new WaybillReader(dbService),
    new WaybillRepository(dbService),
    {} as never,
    {} as never,
    new FulfillmentCommandService(dbService),
    {} as never,
    dbService,
    logistics.allocationSettler,
  );
  return {
    logistics,
    outbound: assembleOutbound(tx),
    compositionEdit: wireLineCompositionEdit(dbService, logistics).service,
    waybillManager,
    settler: logistics.allocationSettler,
    allocationTier: wireAllocationTier(dbService, logistics.allocationSettler, logistics.workflowGate),
    judge: new StockAllocationJudge(dbService, {
      setStockAllocationDrift: () => undefined,
    } as unknown as MetricsService),
  };
}

export function worldKeys(world: ScenarioWorld): StockKey[] {
  return world.skuIds.map((skuId) => ({ warehouseId: world.warehouseId, skuId }));
}

/** 새 주문의 줄 — 1~2줄, 서로 다른 SKU, 수량 1~4 */
export function randomOrderLines(world: ScenarioWorld, random: () => number): Array<{ skuId: string; qty: number }> {
  return shuffled(world.skuIds, random)
    .slice(0, intBetween(random, 1, 2))
    .map((skuId) => ({ skuId, qty: intBetween(random, 1, 4) }));
}

/**
 * 판매주문 하나를 만들고 실제 서비스(`fulfillments.create`)로 출고주문·상자·예약을 잡은 뒤 발견 시각을 맞춘다.
 * 판매주문·상품매칭은 테스트 데이터로 직접 넣는다(예약·원장은 건드리지 않는다). 계획·출고까지 갈 수 있게 수령인과 채널 품목 번호를 채운다.
 */
export async function placeOrder(
  tx: DbTx,
  world: ScenarioWorld,
  args: { lines: Array<{ skuId: string; qty: number }>; discoveredAt: Date },
): Promise<ScenarioOrder> {
  const [salesOrder] = await tx
    .insert(wmsTables.salesOrders)
    .values({
      channelOrderId: `scenario-${randomUUID().slice(0, 8)}`,
      salesChannel: 'medusa',
      status: 'confirmed',
      shippingAddress: SCENARIO_RECIPIENT,
      orderDate: new Date(),
      // 발견 시각을 출고주문보다 먼저 적는다 — 출고주문을 만들며 맞추기가 이 시각으로 제자리를 찾는다
      createdAt: args.discoveredAt,
    })
    .returning();
  for (const line of args.lines) {
    const variantId = randomUUID();
    await tx.insert(wmsTables.salesOrderLines).values({
      salesOrderId: salesOrder.id,
      variantId,
      productName: 'scenario product',
      quantity: line.qty,
      unitPrice: 1000,
      channelOrderItemId: `scenario-item-${randomUUID()}`,
      channelProductId: `scenario-product-${randomUUID()}`,
    });
    await seedMatching(tx, { variantId, skuId: line.skuId });
  }
  await world.services
    .on(tx)
    .logistics.fulfillments.create({ salesOrderId: salesOrder.id, warehouseId: world.warehouseId }, tx);
  return { salesOrderId: salesOrder.id, discoveredAt: args.discoveredAt };
}

/** 세계의 크기 — 시나리오 검사는 기본값(SKU 3, 재고 2~9, 주문 4~8)을 쓴다. 부하 측정(L5)이 더 크게 쓴다 */
export interface ScenarioWorldShape {
  skuCount: number;
  stock: [number, number];
  orders: [number, number];
}
const DEFAULT_SHAPE: ScenarioWorldShape = { skuCount: 3, stock: [2, 9], orders: [4, 8] };

/** 창고 1, SKU 3, 재고 2~9 씩, 주문 4~8 개(기본). 키 전부를 한 번 맞춘 뒤, 다 받은 draft 상자의 절반쯤을 계획해 고정분을 만든다. */
export async function seedScenarioWorld(
  tx: DbTx,
  random: () => number,
  shape: ScenarioWorldShape = DEFAULT_SHAPE,
): Promise<ScenarioWorld> {
  const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
  const { holderId } = await seedHolder(tx);
  const [profile] = await tx
    .insert(wmsTables.deliveryProfiles)
    .values({
      name: `scenario-profile-${randomUUID()}`,
      sourceType: 'in_house',
      senderSnapshot: { name: 'Scenario Sender', phone: '02-0000-0000' },
      originAddressSnapshot: { address: 'Origin' },
      returnAddressSnapshot: { address: 'Return' },
      carrierAccountRef: 'scenario-center',
      supportedFulfillmentModes: ['in_house'],
    })
    .returning();
  const skuIds: string[] = [];
  const barcodes: Record<string, string> = {};
  for (let index = 0; index < shape.skuCount; index += 1) {
    const { skuId } = await seedSku(tx, holderId);
    await tx.update(wmsTables.skus).set({ deliveryProfileId: profile.id }).where(eq(wmsTables.skus.id, skuId));
    const barcode = `882${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    await tx.insert(wmsTables.skuBarcodes).values({ skuId, barcode, isPrimary: true });
    skuIds.push(skuId);
    barcodes[skuId] = barcode;
  }
  const world: ScenarioWorld = {
    warehouseId,
    locationId,
    holderId,
    profileId: profile.id,
    skuIds,
    barcodes,
    orders: [],
    boxOrdinals: new Map(),
    actor: { id: randomUUID(), roles: ['master'] },
    services: { on: servicesOn },
  };
  const services = world.services.on(tx);
  for (const skuId of skuIds) {
    await receiveStock(services.logistics.command, tx, {
      skuId,
      warehouseId,
      locationId,
      quantity: intBetween(random, ...shape.stock),
    });
  }

  // 발견 시각은 서로 다르고 만든 순서와 다르다 — 늦게 만든 주문이 먼저 발견된 것이면 앞 주문의 재고를 가져와야 한다
  const count = intBetween(random, ...shape.orders);
  const slots = shuffled(
    Array.from({ length: count }, (_, index) => index),
    random,
  );
  for (const slot of slots) {
    const order = await placeOrder(tx, world, {
      lines: randomOrderLines(world, random),
      discoveredAt: new Date(DISCOVERY_BASE + slot * HOUR),
    });
    world.orders.push(order);
  }

  // 출고주문을 만들 때마다 맞췄으니 이미 맞는 상태다 — 출발 판정(«출발» 걸음)이 그것을 확인한다

  for (const box of await loadBoxes(tx, world)) {
    if (box.status !== 'draft' || box.inBatch || !isFullyReserved(box) || random() >= 0.5) continue;
    await services.outbound.planning.plan(
      box.id,
      {
        shippingProfileId: world.profileId,
        expectedManifestVersion: box.manifestVersion,
        expectedReservationVersion: box.reservationVersion,
      },
      `scenario-seed-plan-${randomUUID()}`,
      world.actor,
      tx,
    );
  }
  return world;
}

export interface ScenarioLine {
  id: string;
  shipmentId: string;
  qty: number;
  lineVersion: number;
  reservedQty: number;
  skuId: string;
  itemId: string;
  tier: AllocationTier;
  salesOrderId: string | null;
  salesOrderLineId: string | null;
  confirmedQty: number;
  confirmedRows: number;
}

export interface ScenarioBox {
  id: string;
  status: string;
  manifestVersion: number;
  reservationVersion: number;
  /** 살아 있는 배치 작업 항목이 있다 */
  inBatch: boolean;
  lines: ScenarioLine[];
}

export function isFullyReserved(box: ScenarioBox): boolean {
  return box.lines.length > 0 && box.lines.every((line) => line.confirmedQty === line.qty);
}

/** 수요 줄을 가진 상자 — draft 이고 살아 있는 배치 작업 항목이 없다(설계 §1) */
export function isDemandBox(box: ScenarioBox): boolean {
  return box.status === 'draft' && !box.inBatch;
}

/** 세계의 살아 있는 상자(draft·planned·recovery_required)와 그 줄, 줄마다 지금 확정 예약. */
export async function loadBoxes(tx: DbTx, world: ScenarioWorld): Promise<ScenarioBox[]> {
  const shipments = await tx
    .select({
      id: wmsTables.shipments.id,
      status: wmsTables.shipments.status,
      manifestVersion: wmsTables.shipments.manifestVersion,
      reservationVersion: wmsTables.shipments.reservationVersion,
    })
    .from(wmsTables.shipments)
    .where(
      and(
        eq(wmsTables.shipments.warehouseId, world.warehouseId),
        inArray(wmsTables.shipments.status, [...ACTIVE_SHIPMENT_STATUSES]),
      ),
    )
    .orderBy(wmsTables.shipments.id);
  if (shipments.length === 0) return [];
  const shipmentIds = shipments.map((shipment) => shipment.id);

  const lines = await tx
    .select({
      id: wmsTables.shipmentLines.id,
      shipmentId: wmsTables.shipmentLines.shipmentId,
      qty: wmsTables.shipmentLines.qty,
      lineVersion: wmsTables.shipmentLines.lineVersion,
      reservedQty: wmsTables.shipmentLines.reservedQty,
      skuId: wmsTables.shipmentLines.skuId,
      itemId: wmsTables.fulfillmentOrderItems.id,
      tier: wmsTables.fulfillmentOrderItems.allocationTier,
      salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId,
      salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds))
    .orderBy(wmsTables.shipmentLines.id);

  const reservations =
    lines.length === 0
      ? []
      : await tx
          .select({
            lineId: wmsTables.stockReservations.shipmentLineId,
            quantity: wmsTables.stockReservations.quantity,
          })
          .from(wmsTables.stockReservations)
          .where(
            and(
              inArray(
                wmsTables.stockReservations.shipmentLineId,
                lines.map((line) => line.id),
              ),
              eq(wmsTables.stockReservations.status, 'confirmed'),
            ),
          );
  const confirmed = new Map<string, { qty: number; rows: number }>();
  for (const row of reservations) {
    const entry = confirmed.get(row.lineId) ?? { qty: 0, rows: 0 };
    confirmed.set(row.lineId, { qty: entry.qty + row.quantity, rows: entry.rows + 1 });
  }

  const workItems = await tx
    .select({ shipmentId: wmsTables.outboundBatchWorkItems.shipmentId })
    .from(wmsTables.outboundBatchWorkItems)
    .where(
      and(
        inArray(wmsTables.outboundBatchWorkItems.shipmentId, shipmentIds),
        notInArray(wmsTables.outboundBatchWorkItems.status, ['excluded', 'completed']),
      ),
    );
  const inBatch = new Set(workItems.map((row) => row.shipmentId));

  const loaded = shipments.map((shipment) => ({
    ...shipment,
    inBatch: inBatch.has(shipment.id),
    lines: lines
      .filter((line) => line.shipmentId === shipment.id)
      .map((line) => ({
        ...line,
        confirmedQty: confirmed.get(line.id)?.qty ?? 0,
        confirmedRows: confirmed.get(line.id)?.rows ?? 0,
      }))
      .sort((a, b) => compareKeys(lineKey(world, a), lineKey(world, b))),
  }));
  return inStableOrder(world, loaded);
}

/**
 * 처음 본 상자에 다음 순번을 준다. 한 걸음에 새 상자가 여럿 보이면(주문 하나가 상자 여럿) 내용으로 순번을 정한다 —
 * 판매주문의 발견 시각, 상태, 줄(SKU 순번·수량). 내용까지 같으면 그 사이의 순서는 id 를 따른다.
 */
function inStableOrder(world: ScenarioWorld, boxes: ScenarioBox[]): ScenarioBox[] {
  const unseen = boxes
    .filter((box) => !world.boxOrdinals.has(box.id))
    .sort((a, b) => compareKeys(boxKey(world, a), boxKey(world, b)));
  for (const box of unseen) world.boxOrdinals.set(box.id, world.boxOrdinals.size);
  const ordinal = (box: ScenarioBox) => world.boxOrdinals.get(box.id) ?? 0;
  return [...boxes].sort((a, b) => ordinal(a) - ordinal(b));
}

function lineKey(world: ScenarioWorld, line: ScenarioLine): Array<number | string> {
  return [world.skuIds.indexOf(line.skuId), line.qty, line.id];
}

function boxKey(world: ScenarioWorld, box: ScenarioBox): Array<number | string> {
  const discovered = Math.min(
    ...box.lines.map(
      (line) =>
        world.orders.find((order) => order.salesOrderId === line.salesOrderId)?.discoveredAt.getTime() ??
        Number.MAX_SAFE_INTEGER,
    ),
  );
  const content = box.lines.map((line) => `${world.skuIds.indexOf(line.skuId)}x${line.qty}`).join(',');
  return [discovered, box.status, content, box.id];
}

function compareKeys(a: Array<number | string>, b: Array<number | string>): number {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; rejection: string };

/**
 * 서비스 호출 하나를 savepoint 로 감싼다. 도메인 거절(4xx — 409 등)이면 savepoint 를 되돌리고 거절로 돌려준다 —
 * 감싸지 않으면 실패한 문장이 바깥 트랜잭션을 중단시킨다. 그 밖의 예외는 그대로 던진다(삼키지 않는다).
 */
export async function attempt<T>(tx: DbTx, body: (savepoint: DbTx) => Promise<T>): Promise<Attempt<T>> {
  try {
    // drizzle 의 중첩 transaction 은 같은 연결의 savepoint 트랜잭션을 주지만 타입은 스키마 제네릭이 다른 PgTransaction 이다 —
    // 런타임 객체는 DbTx 와 같다(inRollbackTx·shipment-planning 스펙과 같은 문서화된 캐스트)
    const value = await tx.transaction((savepoint) => body(savepoint as unknown as DbTx));
    return { ok: true, value };
  } catch (error) {
    if (isDomainRejection(error)) return { ok: false, rejection: describeError(error) };
    throw error;
  }
}

/**
 * 도메인 거절 — 4xx 로 끝나는 예외. 다만 불변식 위반(`FULFILLMENT_INVARIANT_VIOLATION`, 409)과
 * 배정 잠금 실패(`STOCK_ALLOCATION_BUSY`, 경합 없는 한 연결에서는 나면 안 된다)는 거절이 아니라 결함이다.
 */
export function isDomainRejection(error: unknown): boolean {
  if (error instanceof StockAllocationBusyError) return false;
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return status >= 400 && status < 500 && codeOf(error) !== 'FULFILLMENT_INVARIANT_VIOLATION';
  }
  if (error instanceof ApplicationException) {
    const status = error.getHttpStatus();
    return status >= 400 && status < 500;
  }
  return false;
}

function codeOf(error: HttpException): string | undefined {
  const response = error.getResponse();
  return typeof response === 'object' && response !== null ? (response as { code?: string }).code : undefined;
}

const MESSAGE_LIMIT = 4000;

/**
 * 실패 메시지에 실을 예외 설명 — 문자열만 만든다. 예외 객체를 단언·cause 에 그대로 실으면 jest 가 트랜잭션·DB 객체까지 찍다 죽는다.
 */
export function describeError(error: unknown): string {
  let text: string;
  if (error instanceof HttpException) {
    const response = error.getResponse();
    text = `${error.name}(${error.getStatus()}) ${typeof response === 'string' ? response : JSON.stringify(response)}`;
  } else if (error instanceof Error) {
    const frames = (error.stack ?? '').split('\n').slice(1, 8).join('\n');
    text = `${error.name}: ${error.message}\n${frames}`;
  } else {
    text = String(error);
  }
  return text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT)}…` : text;
}
