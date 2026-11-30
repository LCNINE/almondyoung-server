import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { eq, and, getTableColumns, sum, SQL } from 'drizzle-orm';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { readWarehouseAvailability } from '../availability/warehouse-availability';

export interface Reservation {
  id: string;
  targetType: string;
  targetId: string;
  skuId: string;
  warehouseId: string;
  quantity: number;
  status: string;
  fulfillmentOrderItemId: string | null;
  shipmentLineId: string | null;
  /** 상자 줄 예약이면 그 줄의 출고주문 항목의 출고주문 — 화면이 그 주문의 순위를 바꾼다. 다른 대상의 예약은 null */
  fulfillmentOrderId: string | null;
  timeoutAt: Date | null;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReservationSummary {
  skuId: string;
  warehouseId: string;
  totalReserved: number;
  byTarget: {
    targetType: string;
    targetId: string;
    quantity: number;
  }[];
}

@Injectable()
export class UnifiedReservationService {
  private readonly logger = new Logger(UnifiedReservationService.name);

  constructor(
    private readonly db: DbService<typeof wmsSchema>,
    private readonly productSellableQuantity: ProductSellableQuantityService,
  ) {}

  /**
   * 예약 해제
   */
  // allocation-settle: 상자 줄 예약이 아닌 옛 출고주문 대상 행만 푼다(야간 좀비 정리). 상자 줄 예약은 맞추기만 고친다
  async releaseReservation(id: string, tx?: DbTx): Promise<void> {
    return this.db.run(async (trx) => {
      const [current] = await trx
        .select({ targetType: wmsTables.stockReservations.targetType })
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.id, id));

      if (!current) {
        throw new BadRequestException(`Reservation ${id} not found`);
      }
      // 상자 줄 예약은 재고 배정 맞추기(settle)만 고친다 — 여기서 풀면 배정 함수가 곧바로 다시 주고 상자 재계산도 빠진다.
      if (current.targetType === 'SHIPMENT_LINE') {
        throw new Error(
          `Shipment-line reservation ${id} is owned by stock allocation settle; it cannot be released here`,
        );
      }

      const [updated] = await trx
        .update(wmsTables.stockReservations)
        .set({
          status: 'released',
          updatedAt: new Date(),
        })
        .where(eq(wmsTables.stockReservations.id, id))
        .returning();

      if (!updated) {
        throw new BadRequestException(`Reservation ${id} not found`);
      }

      await this.productSellableQuantity.recalculateAndPublishForSku(updated.skuId, trx);

      this.logger.log(`Released reservation ${id}`);
    }, tx);
  }

  /** V2 callers already hold the `(sku, warehouse)` advisory lock before this read. */
  async getAvailableQuantity(skuId: string, warehouseId: string, tx: DbTx): Promise<number> {
    return this.getAvailableStock(skuId, warehouseId, tx);
  }

  /** Keep sellable projections in sync after a reservation-set mutation performed by a domain owner. */
  // allocation-settle: 예약을 고친 쪽(맞추기·출고 소모·회수 복원)이 부르는 통로 — 배정은 부르는 쪽이 이미 맞췄다
  async recalculateSellableForSku(skuId: string, tx: DbTx): Promise<void> {
    await this.productSellableQuantity.recalculateAndPublishForSku(skuId, tx);
  }

  /**
   * 특정 Target의 예약 현황 조회 (FO/Task가 어떤 SKU를 예약했는지)
   */
  async getReservationsByTarget(targetType: string, targetId: string, tx?: DbTx): Promise<Reservation[]> {
    return this.confirmedReservationsWhere(
      tx ?? this.db.db,
      and(eq(wmsTables.stockReservations.targetType, targetType), eq(wmsTables.stockReservations.targetId, targetId)),
    );
  }

  /**
   * 특정 SKU의 예약 현황 조회 (SKU가 어떤 FO/Task에 묶여있는지)
   */
  async getReservationsBySku(skuId: string, warehouseId?: string, tx?: DbTx): Promise<Reservation[]> {
    const db = tx ?? this.db.db;

    const conditions = [eq(wmsTables.stockReservations.skuId, skuId)];

    if (warehouseId) {
      conditions.push(eq(wmsTables.stockReservations.warehouseId, warehouseId));
    }

    return this.confirmedReservationsWhere(db, and(...conditions));
  }

  /** 확정 예약 행 전부 + 상자 줄 예약이면 그 줄의 출고주문(출고 테이블은 읽기만 한다) */
  private async confirmedReservationsWhere(
    db: DbTx | DbService<typeof wmsSchema>['db'],
    where: SQL | undefined,
  ): Promise<Reservation[]> {
    const reservations = wmsTables.stockReservations;
    const rows = await db
      .select({
        ...getTableColumns(reservations),
        fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
      })
      .from(reservations)
      .leftJoin(
        wmsTables.shipmentLines,
        and(eq(reservations.targetType, 'SHIPMENT_LINE'), eq(wmsTables.shipmentLines.id, reservations.shipmentLineId)),
      )
      .leftJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(and(where, eq(reservations.status, 'confirmed')));

    return rows satisfies Reservation[];
  }

  /**
   * SKU별 총 예약 수량 조회
   */
  async getTotalReservedQuantity(skuId: string, warehouseId: string, tx?: DbTx): Promise<number> {
    const db = tx ?? this.db.db;

    const result = await db
      .select({ totalReserved: sum(wmsTables.stockReservations.quantity) })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.skuId, skuId),
          eq(wmsTables.stockReservations.warehouseId, warehouseId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );

    return Number(result[0]?.totalReserved || 0);
  }

  /**
   * 창고별 예약 통계
   */
  async getReservationSummary(warehouseId: string, tx?: DbTx): Promise<ReservationSummary[]> {
    const db = tx ?? this.db.db;

    const reservations = await db.query.stockReservations.findMany({
      where: and(
        eq(wmsTables.stockReservations.warehouseId, warehouseId),
        eq(wmsTables.stockReservations.status, 'confirmed'),
      ),
    });

    // SKU별로 그룹화
    const summary = new Map<string, ReservationSummary>();

    for (const reservation of reservations) {
      const key = `${reservation.skuId}:${reservation.warehouseId}`;

      if (!summary.has(key)) {
        summary.set(key, {
          skuId: reservation.skuId,
          warehouseId: reservation.warehouseId,
          totalReserved: 0,
          byTarget: [],
        });
      }

      const item = summary.get(key)!;
      item.totalReserved += reservation.quantity;
      item.byTarget.push({
        targetType: reservation.targetType,
        targetId: reservation.targetId,
        quantity: reservation.quantity,
      });
    }

    return Array.from(summary.values());
  }

  /**
   * 사용가능한 재고 계산 (ON_HAND - 예약됨)
   */
  private async getAvailableStock(skuId: string, warehouseId: string, tx?: DbTx): Promise<number> {
    const db = tx ?? this.db.db;

    // 기존 시그니처 유지를 위한 좁히기 — 이 메서드의 tx 전파 형태 변경은 별건(ADR-0025).
    // 산식·단일 statement 원자성은 availability 모듈이 소유한다.
    const { available } = await readWarehouseAvailability(db as DbTx, skuId, warehouseId);
    return available;
  }
}
