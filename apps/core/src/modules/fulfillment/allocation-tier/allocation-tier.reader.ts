import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  AllocationTierLineDto,
  AllocationTierPreviewDto,
  AllocationTierTargetDto,
  AllocationTierUnaffectedDto,
} from '../dto/allocation-tier.dto';
import { ACTIVE_SHIPMENT_STATUSES } from '../fulfillment-order/fulfillment-order-projection';
import { loadSellmateItemIds } from '../services/sellmate-handed-over-shipments';
import type { AllocationTier } from '../stock-allocation/allocate';
import { readAllocationInputs, readCurrentAllocation, StockKey } from '../stock-allocation/allocation-inputs.reader';
import { combinedTierOf } from './combined-tier';
import { previewTierChange, TierChangePreview, TierChangeRequest } from './tier-change.preview';
import { tierChangeToken } from './tier-change.token';

/** 순위를 바꿀 출고주문 항목과 그 지금 순위 */
export interface TierTargetItem {
  id: string;
  tier: AllocationTier;
  excludedPreviousTier: AllocationTier | null;
}

/**
 * 한 시점의 순위 변경 계산 — 미리보기와 적용(잠금 아래에서 한 번 더)이 같은 이 계산을 쓴다.
 * `requests` 는 지금 순위가 바꿀 순위와 다른 항목만이다(이미 그 순위인 항목은 바뀌지 않는다).
 */
export interface TierChangeFrame {
  tier: AllocationTier;
  targets: TierTargetItem[];
  requests: TierChangeRequest[];
  /** 대상 항목의 수요 줄이 있는 (창고, SKU) — 맞출 키 */
  keys: StockKey[];
  preview: TierChangePreview;
  token: string;
  /** 키들의 수요 줄 → 출고주문 항목 */
  itemByLine: ReadonlyMap<string, string>;
}

export interface TierChangeDescription {
  orderNos: string[];
  gains: AllocationTierLineDto[];
  losses: AllocationTierLineDto[];
  unaffected: AllocationTierUnaffectedDto[];
  blocked: AllocationTierPreviewDto['blocked'];
}

const compareText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
const keyOf = (key: StockKey) => `${key.warehouseId}:${key.skuId}`;

/** 순위 변경 미리보기의 읽기 — 대상 항목을 풀고, 배정 입력·지금 배정·상자 줄·사실을 읽어 `previewTierChange` 에 넘긴다. */
@Injectable()
export class AllocationTierReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  preview(dto: AllocationTierTargetDto, tx?: DbTx): Promise<AllocationTierPreviewDto> {
    return this.dbService.run(async (trx) => {
      const frame = await this.frame(trx, await this.loadTargetIds(trx, dto), dto.tier);
      const described = await this.describe(trx, frame);
      // 바뀔 순위가 없으면 적용은 맞추지 않는다(changeId null) — 미리보기도 저장된 배정의 어긋남을 «얻고 잃음»으로 보이지 않는다.
      // 어긋남 정리는 이 명령의 일이 아니다(운영 명령·판정자의 일)
      const nothingToChange = frame.requests.length === 0;
      return {
        tier: dto.tier,
        from: combinedTierOf(frame.targets.filter((t) => t.tier !== dto.tier).map((t) => t.tier)),
        token: frame.token,
        nothingToChange,
        ...described,
        ...(nothingToChange ? { gains: [], losses: [] } : {}),
      };
    }, tx);
  }

  /**
   * 대상 출고주문 항목 id(정렬) — 두 경로 모두 살아 있는 항목(`qty - canceled_qty > 0`)만이다.
   * 주문 전체면 그 출고주문의 살아 있는 항목 전부, 항목들이면 그 항목들 가운데 살아 있는 것 + 같은 출고주문에서 같은 주문 라인
   * (`sales_order_line_id`)을 가진 살아 있는 항목(세트). 없는 id 는 404, 살아 있는 항목이 하나도 없어도 404.
   */
  async loadTargetIds(
    trx: DbTx,
    target: Pick<AllocationTierTargetDto, 'fulfillmentOrderId' | 'fulfillmentOrderItemIds'>,
  ): Promise<string[]> {
    const itemIds = target.fulfillmentOrderItemIds ?? [];
    const byOrder = target.fulfillmentOrderId !== undefined;
    if (byOrder === itemIds.length > 0) {
      throw new BadRequestError('fulfillmentOrderId 와 fulfillmentOrderItemIds 가운데 정확히 하나를 보내야 합니다');
    }
    const items = wmsTables.fulfillmentOrderItems;
    const live = sql`${items.qty} - ${items.canceledQty} > 0`;

    if (target.fulfillmentOrderId !== undefined) {
      const [order] = await trx
        .select({ id: wmsTables.fulfillmentOrders.id })
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, target.fulfillmentOrderId));
      if (!order) throw new NotFoundError(`Fulfillment order not found: ${target.fulfillmentOrderId}`);
      const rows = await trx
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.fulfillmentOrderId, order.id), live));
      return this.nonEmpty(rows.map((row) => row.id));
    }

    const given = [...new Set(itemIds)];
    const found = await trx
      .select({
        id: items.id,
        fulfillmentOrderId: items.fulfillmentOrderId,
        salesOrderLineId: items.salesOrderLineId,
        isLive: sql<boolean>`${live}`,
      })
      .from(items)
      .where(inArray(items.id, given));
    const missing = given.filter((id) => !found.some((row) => row.id === id));
    if (missing.length > 0) throw new NotFoundError(`Fulfillment order items not found: ${missing.sort().join(', ')}`);

    // 살아 있지 않은(전량 취소된) 항목은 조용히 뺀다 — 주문 전체 경로와 같은 대상
    const liveGiven = found.filter((row) => row.isLive);
    const ids = new Set(liveGiven.map((row) => row.id));
    const sets = liveGiven.filter((row) => row.salesOrderLineId !== null);
    if (sets.length > 0) {
      const pairs = sets.map((row) => sql`(${row.fulfillmentOrderId}::uuid, ${row.salesOrderLineId})`);
      const siblings = await trx
        .select({ id: items.id })
        .from(items)
        .where(
          and(sql`(${items.fulfillmentOrderId}, ${items.salesOrderLineId}) IN (${sql.join(pairs, sql`, `)})`, live),
        );
      for (const row of siblings) ids.add(row.id);
    }
    return this.nonEmpty([...ids]);
  }

  private nonEmpty(ids: string[]): string[] {
    if (ids.length === 0) throw new NotFoundError('바꿀 수 있는 항목이 없습니다');
    return ids.sort(compareText);
  }

  /** 지금 순위를 읽어 미리보기를 계산한다. 쓰지 않는다. */
  async frame(trx: DbTx, itemIds: readonly string[], tier: AllocationTier): Promise<TierChangeFrame> {
    const targets = await this.readTargets(trx, itemIds);
    const requests = targets
      .filter((target) => target.tier !== tier)
      .map((target) => ({ fulfillmentOrderItemId: target.id, tier }));
    const targetIds = new Set(itemIds);

    // 대상 항목의 줄이 든 draft 상자의 키를 넓게 고른 뒤, 그 항목의 수요 줄이 실제로 있는 키만 남긴다 —
    // 수요 줄의 정의(배치 작업 항목 등)는 배정 입력 리더 한 곳에만 둔다
    const candidates = await this.draftKeysOf(trx, itemIds);
    const inputs = (await readAllocationInputs(trx, candidates)).filter((input) =>
      input.lines.some((line) => targetIds.has(line.fulfillmentOrderItemId)),
    );
    const keys = inputs
      .map(({ warehouseId, skuId }) => ({ warehouseId, skuId }))
      .sort((a, b) => compareText(keyOf(a), keyOf(b)));
    const demandLines = inputs.flatMap((input) => input.lines);
    const itemByLine = new Map(demandLines.map((line) => [line.lineId, line.fulfillmentOrderItemId]));

    const boxLines = await this.loadBoxLines(trx, [...new Set(demandLines.map((line) => line.shipmentId))]);
    const current = await readCurrentAllocation(trx, keys);
    const outsideKeys = [...boxLines.values()].flat().filter((line) => !itemByLine.has(line.lineId));
    for (const [lineId, qty] of await this.loadConfirmedByLine(
      trx,
      outsideKeys.map((line) => line.lineId),
    )) {
      current.set(lineId, qty);
    }

    const facts = await this.loadFacts(trx, itemIds, new Set(itemByLine.keys()));
    const preview = previewTierChange(inputs, current, boxLines, requests, facts);
    return { tier, targets, requests, keys, preview, token: tierChangeToken(requests, preview), itemByLine };
  }

  /** 화면이 읽을 꼴 — 주문 번호·상품 이름을 붙이고 얻는 줄과 잃는 줄로 나눈다. */
  async describe(trx: DbTx, frame: TierChangeFrame): Promise<TierChangeDescription> {
    const lines = frame.preview.boxes.flatMap((box) =>
      box.lines.map((line) => ({ ...line, readyBefore: box.readyBefore, readyAfter: box.readyAfter })),
    );
    const lineInfo = await this.loadLineInfo(
      trx,
      lines.map((line) => line.lineId),
    );
    const itemOrderNos = await this.loadItemOrderNos(trx, [
      ...frame.targets.map((target) => target.id),
      ...frame.preview.unaffected.map((entry) => entry.fulfillmentOrderItemId),
    ]);
    const toDto = (line: (typeof lines)[number]): AllocationTierLineDto => {
      const info = lineInfo.get(line.lineId);
      if (!info) throw new Error(`shipment line ${line.lineId} disappeared while describing a tier change`);
      return {
        orderNo: info.orderNo,
        skuName: info.skuName,
        fromQty: line.fromQty,
        toQty: line.toQty,
        readyBefore: line.readyBefore,
        readyAfter: line.readyAfter,
      };
    };

    const unaffected = new Map<string, AllocationTierUnaffectedDto>();
    for (const entry of frame.preview.unaffected) {
      const orderNo = itemOrderNos.get(entry.fulfillmentOrderItemId) ?? entry.fulfillmentOrderItemId;
      unaffected.set(`${orderNo}:${entry.reason}`, { orderNo, reason: entry.reason });
    }
    const rejectedReasons = new Set(frame.preview.rejected.map((entry) => entry.reason));

    return {
      orderNos: [...new Set(frame.targets.map((target) => itemOrderNos.get(target.id) ?? target.id))].sort(compareText),
      gains: lines.filter((line) => line.toQty > line.fromQty).map(toDto),
      losses: lines.filter((line) => line.toQty < line.fromQty).map(toDto),
      unaffected: [...unaffected.values()],
      blocked: frame.targets.some((target) => target.excludedPreviousTier !== null)
        ? 'allocation_excluded'
        : rejectedReasons.has('handed_over')
          ? 'handed_over'
          : rejectedReasons.has('supplier_box')
            ? 'supplier_box'
            : null,
    };
  }

  private async readTargets(trx: DbTx, itemIds: readonly string[]): Promise<TierTargetItem[]> {
    if (itemIds.length === 0) return [];
    const items = wmsTables.fulfillmentOrderItems;
    const rows = await trx
      .select({
        id: items.id,
        tier: items.allocationTier,
        excludedPreviousTier: items.allocationExcludePreviousTier,
      })
      .from(items)
      .where(inArray(items.id, [...itemIds]));
    return rows.sort((a, b) => compareText(a.id, b.id));
  }

  /** 대상 항목의 줄이 든 창고 draft 상자의 (창고, SKU) — 수요 줄의 키를 포함하는 넓은 후보 */
  private async draftKeysOf(trx: DbTx, itemIds: readonly string[]): Promise<StockKey[]> {
    if (itemIds.length === 0) return [];
    const rows = await trx
      .selectDistinct({ warehouseId: wmsTables.shipments.warehouseId, skuId: wmsTables.shipmentLines.skuId })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .where(
        and(
          inArray(wmsTables.shipmentLines.fulfillmentOrderItemId, [...itemIds]),
          eq(wmsTables.shipments.status, 'draft'),
        ),
      );
    return rows.flatMap((row) => (row.warehouseId ? [{ warehouseId: row.warehouseId, skuId: row.skuId }] : []));
  }

  /** 상자마다 모든 줄(다른 SKU 포함)과 그 필요 수량 */
  private async loadBoxLines(
    trx: DbTx,
    shipmentIds: readonly string[],
  ): Promise<Map<string, Array<{ lineId: string; qty: number }>>> {
    const boxes = new Map<string, Array<{ lineId: string; qty: number }>>();
    if (shipmentIds.length === 0) return boxes;
    const rows = await trx
      .select({
        lineId: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        qty: wmsTables.shipmentLines.qty,
      })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.shipmentId, [...shipmentIds]));
    for (const row of rows) {
      const list = boxes.get(row.shipmentId) ?? [];
      list.push({ lineId: row.lineId, qty: row.qty });
      boxes.set(row.shipmentId, list);
    }
    return boxes;
  }

  /** 줄마다 지금 확정 예약 합 — 영향받는 키 밖 SKU 줄의 «다 받았나» 판정에만 쓴다(배정 입력이 아니다) */
  private async loadConfirmedByLine(trx: DbTx, lineIds: readonly string[]): Promise<Map<string, number>> {
    if (lineIds.length === 0) return new Map();
    const reservations = wmsTables.stockReservations;
    const rows = await trx
      .select({ lineId: reservations.shipmentLineId, qty: sql<string>`SUM(${reservations.quantity})` })
      .from(reservations)
      .where(and(inArray(reservations.shipmentLineId, [...lineIds]), eq(reservations.status, 'confirmed')))
      .groupBy(reservations.shipmentLineId);
    return new Map(rows.map((row) => [row.lineId, Number(row.qty)]));
  }

  /**
   * 대상 항목의 사실 — 셀메이트에 넘긴 주문의 항목, 입점사 상자의 항목, 작업 중인 상자에 줄이 있는 항목.
   * 작업 중 = 살아 있는 창고 상자의 줄인데 수요 줄(`demandLineIds`)이 아니다(draft 가 아니거나 배치에 든 상자).
   */
  private async loadFacts(trx: DbTx, itemIds: readonly string[], demandLineIds: ReadonlySet<string>) {
    const lines =
      itemIds.length === 0
        ? []
        : await trx
            .select({
              lineId: wmsTables.shipmentLines.id,
              itemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
              warehouseId: wmsTables.shipments.warehouseId,
              supplierId: wmsTables.shipments.supplierId,
            })
            .from(wmsTables.shipmentLines)
            .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
            .where(
              and(
                inArray(wmsTables.shipmentLines.fulfillmentOrderItemId, [...itemIds]),
                inArray(wmsTables.shipments.status, [...ACTIVE_SHIPMENT_STATUSES]),
              ),
            );
    return {
      handedOverItemIds: await loadSellmateItemIds(trx, itemIds),
      supplierItemIds: new Set(lines.filter((line) => line.supplierId !== null).map((line) => line.itemId)),
      inProgressItemIds: new Set(
        lines
          .filter((line) => line.supplierId === null && line.warehouseId !== null && !demandLineIds.has(line.lineId))
          .map((line) => line.itemId),
      ),
    };
  }

  private async loadLineInfo(
    trx: DbTx,
    lineIds: readonly string[],
  ): Promise<Map<string, { orderNo: string; skuName: string }>> {
    if (lineIds.length === 0) return new Map();
    const rows = await trx
      .select({
        lineId: wmsTables.shipmentLines.id,
        orderNo: this.orderNoSql(),
        skuName: wmsTables.skus.name,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
      .where(inArray(wmsTables.shipmentLines.id, [...lineIds]));
    return new Map(rows.map((row) => [row.lineId, { orderNo: row.orderNo, skuName: row.skuName }]));
  }

  private async loadItemOrderNos(trx: DbTx, itemIds: readonly string[]): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();
    const rows = await trx
      .select({ itemId: wmsTables.fulfillmentOrderItems.id, orderNo: this.orderNoSql() })
      .from(wmsTables.fulfillmentOrderItems)
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(inArray(wmsTables.fulfillmentOrderItems.id, [...new Set(itemIds)]));
    return new Map(rows.map((row) => [row.itemId, row.orderNo]));
  }

  /** 주문 번호 — 판매주문의 표시 번호, 없으면 채널 주문 번호, 판매주문이 없으면 출고주문 id */
  private orderNoSql() {
    return sql<string>`COALESCE(${wmsTables.salesOrders.displayOrderNo}, ${wmsTables.salesOrders.channelOrderId}, ${wmsTables.fulfillmentOrders.id}::text)`;
  }
}
