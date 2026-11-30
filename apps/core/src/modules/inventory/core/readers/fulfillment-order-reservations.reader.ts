import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { sql } from 'drizzle-orm';
import { DbTx, wmsSchema } from '../../schema/inventory.schema';
import { FulfillmentOrderReservationsQueryDto } from '../dto/reservation/fulfillment-order-reservations-query.dto';
import {
  FulfillmentOrderReservationDto,
  FulfillmentOrderReservationsResponseDto,
} from '../dto/reservation/fulfillment-order-reservations-response.dto';

interface ReservationRow {
  fulfillment_order_id: string;
  fulfillment_status: string;
  total: string | number;
  reservation_id: string | null;
  shipment_line_id: string | null;
  box_id: string | null;
  box_status: string | null;
  box_warehouse_id: string | null;
  line_fo_id: string | null;
  line_sku_id: string | null;
  foi_sku_id: string | null;
  target_type: string | null;
  target_id: string | null;
  warehouse_id: string | null;
  sku_id: string | null;
  quantity: number | null;
  invalidated_at: Date | null;
}

const TERMINAL_FO = new Set(['shipped', 'completed', 'canceled']);
const TERMINAL_BOX = new Set(['shipped', 'in_transit', 'delivered', 'failed', 'canceled', 'superseded']);

function attentionReasons(row: ReservationRow): string[] {
  const reasons: string[] = [];

  if (TERMINAL_FO.has(row.fulfillment_status)) reasons.push('fulfillment_order_terminal');
  if (row.box_status && TERMINAL_BOX.has(row.box_status)) reasons.push('box_terminal');
  if (row.invalidated_at) reasons.push('invalidated_confirmed');

  const targetMatches =
    (row.target_type === 'SHIPMENT_LINE' && row.target_id === row.shipment_line_id) ||
    (row.target_type === 'FULFILLMENT_ORDER' && row.target_id === row.fulfillment_order_id);
  if (!targetMatches) reasons.push('target_mismatch');
  if (row.line_fo_id !== row.fulfillment_order_id) reasons.push('line_ownership_mismatch');
  if (row.sku_id !== row.line_sku_id || row.line_sku_id !== row.foi_sku_id) reasons.push('sku_mismatch');
  if (row.warehouse_id !== row.box_warehouse_id) reasons.push('warehouse_mismatch');

  return reasons;
}

@Injectable()
export class FulfillmentOrderReservationsReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(
    foId: string,
    query: FulfillmentOrderReservationsQueryDto,
    tx?: DbTx,
  ): Promise<FulfillmentOrderReservationsResponseDto> {
    const db = tx ?? this.dbService.db;

    // FO 존재 여부·전체 건수·현재 페이지를 한 statement의 같은 스냅샷에서 읽는다.
    const rows = (await db.execute(sql`
      WITH fo AS (
        SELECT id, status FROM fulfillment_orders WHERE id = ${foId}
      ), candidate_ids AS (
        SELECT r.id
        FROM fulfillment_order_items foi
        JOIN shipment_lines sl ON sl.fulfillment_order_item_id = foi.id
        JOIN stock_reservations r ON r.shipment_line_id = sl.id
        WHERE foi.fulfillment_order_id = ${foId} AND r.status = 'confirmed'
        UNION
        SELECT r.id
        FROM stock_reservations r
        WHERE r.target_type = 'FULFILLMENT_ORDER'
          AND r.target_id = ${foId}
          AND r.status = 'confirmed'
      ), page AS (
        SELECT r.id AS reservation_id, r.shipment_line_id, sl.shipment_id AS box_id,
               box.status AS box_status, box.warehouse_id AS box_warehouse_id,
               foi.fulfillment_order_id AS line_fo_id, sl.sku_id AS line_sku_id,
               foi.sku_id AS foi_sku_id, r.target_type, r.target_id,
               r.warehouse_id, r.sku_id, r.quantity, r.invalidated_at,
               r.created_at
        FROM candidate_ids candidate
        JOIN stock_reservations r ON r.id = candidate.id
        LEFT JOIN shipment_lines sl ON sl.id = r.shipment_line_id
        LEFT JOIN shipments box ON box.id = sl.shipment_id
        LEFT JOIN fulfillment_order_items foi ON foi.id = sl.fulfillment_order_item_id
        ORDER BY r.created_at, r.id
        LIMIT ${query.limit} OFFSET ${query.offset}
      )
      SELECT fo.id AS fulfillment_order_id, fo.status AS fulfillment_status,
             (SELECT count(*) FROM candidate_ids) AS total,
             page.reservation_id, page.shipment_line_id, page.box_id, page.box_status,
             page.box_warehouse_id, page.line_fo_id, page.line_sku_id, page.foi_sku_id,
             page.target_type, page.target_id, page.warehouse_id, page.sku_id,
             page.quantity, page.invalidated_at
      FROM fo LEFT JOIN page ON TRUE
      ORDER BY page.created_at, page.reservation_id
    `)) as unknown as ReservationRow[];

    if (rows.length === 0) throw new NotFoundException('출고주문을 찾을 수 없습니다.');

    const items: FulfillmentOrderReservationDto[] = rows
      .filter((row): row is ReservationRow & { reservation_id: string } => row.reservation_id !== null)
      .map((row) => ({
        reservationId: row.reservation_id,
        shipmentLineId: row.shipment_line_id!,
        boxId: row.box_id!,
        boxStatus: row.box_status!,
        warehouseId: row.warehouse_id!,
        skuId: row.sku_id!,
        quantity: row.quantity!,
        status: 'confirmed',
        countsTowardAvailability: true,
        attentionReasons: attentionReasons(row),
      }));

    return {
      fulfillmentOrderId: rows[0].fulfillment_order_id,
      fulfillmentStatus: rows[0].fulfillment_status,
      items,
      total: Number(rows[0].total),
      limit: query.limit,
      offset: query.offset,
    };
  }
}
