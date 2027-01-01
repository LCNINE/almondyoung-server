import { createHash } from 'crypto';
import { isUUID } from 'class-validator';
import { BadRequestException, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsSchema, wmsTables, DbTx } from '../../schema/inventory.schema';
import { receiptFactsCtes, ReceiptFactsRow, receiptStateFromFacts } from './inbound-receipt-state.reader';
import {
  inboundPendingQuantitySql,
  inboundReceiptInvalidSql,
} from '../../shared/availability/inbound-origin-availability';
import { PutawayPendingItemDto, PutawayPendingListDto, TodayPutawayListDto } from '../dto/putaway-pending.dto';
import { readSkuImageFileIds } from '../../sku-catalog/services/sku-image-files';
import { readPrimaryBarcodes } from '../../sku-catalog/services/sku-primary-barcode';
import { ResolvedShelf, resolveUsualShelves } from '../../core/services/usual-shelf';

const DAY_MS = 24 * 60 * 60 * 1000;

// Each page remains bounded for handheld clients; LIMIT+1 detects another page.
const PENDING_LIMIT = 200;

interface PendingQuery {
  warehouseId: string;
  days?: number;
  skuIds?: string[];
  cursor?: string;
  originLocationId?: string;
}

interface PendingCursor {
  v: 1;
  scope: string;
  at: string;
  id: string;
  since: string | null;
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.(?:\d{3}|\d{6})Z$/.test(value)) return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) && date.getUTCFullYear() > 0 && date.toISOString() === `${value.slice(0, 23)}Z`
  );
}

function decodeCursor(token: string, scope: string, days?: number): PendingCursor {
  try {
    if (typeof token !== 'string' || token.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error();
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.toString('base64url') !== token) throw new Error();
    const value = JSON.parse(bytes.toString('utf8')) as PendingCursor;
    if (
      value?.v !== 1 ||
      value.scope !== scope ||
      !validTimestamp(value.at) ||
      typeof value.id !== 'string' ||
      !isUUID(value.id) ||
      (days === undefined ? value.since !== null : !validTimestamp(value.since))
    )
      throw new Error();
    return value;
  } catch {
    throw new BadRequestException('Invalid cursor for this putaway query');
  }
}

type PendingItemBase = Omit<
  PutawayPendingItemDto,
  'imageFileIds' | 'usualLocationCode' | 'barcode' | 'canRememberUsual'
>;

/** 같은 SKU 의 사진과 이 창고의 평소 선반을 줄마다 붙인다. 모르는 SKU 는 빈 사진·평소 선반 없음. */
export function withSkuFacts(
  items: readonly PendingItemBase[],
  imageFileIdsBySku: ReadonlyMap<string, string[]>,
  usualBySku: ReadonlyMap<string, ResolvedShelf>,
  barcodeBySku: ReadonlyMap<string, string>,
): PutawayPendingItemDto[] {
  return items.map((item) => {
    const usual = usualBySku.get(item.skuId);

    return {
      ...item,
      imageFileIds: imageFileIdsBySku.get(item.skuId) ?? [],
      // 등록되지 않은 글자는 넣을 수 있는 선반이 아니므로 정해진 선반이 없는 것으로 보인다.
      usualLocationCode: usual?.id ? usual.code : null,
      canRememberUsual: usual?.canRemember ?? false,
      barcode: barcodeBySku.get(item.skuId) ?? null,
    };
  });
}

/**
 * 적치 대기 조회. inbound.service.ts 에 두지 않는 이유는 그 파일이 이미 1100줄이
 * 넘고 조회 규칙 위반이 남아 있어서다 — 신규 조회는 리더로 분리한다.
 */
@Injectable()
export class InboundPutawayReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async listToday(params: { warehouseId: string }, tx?: DbTx): Promise<TodayPutawayListDto> {
    return this.dbService.run(async (trx) => {
      const logs = wmsTables.inboundWorkLogs;
      const ledgers = wmsTables.stockLedgers;
      const onShelf = sql<number>`(COALESCE((
        SELECT SUM(${ledgers.qty}) FROM ${ledgers}
        WHERE ${ledgers.skuId} = ${logs.skuId}
          AND ${ledgers.locationId} = ${logs.toLocationId}
          AND ${ledgers.stockState} = 'ON_HAND'
      ), 0) - COALESCE((
        SELECT SUM(b.qty) FROM batch_inventory_session_balances b
        JOIN batch_inventory_sessions s ON s.id = b.session_id
        WHERE b.sku_id = ${logs.skuId} AND b.source_location_id = ${logs.toLocationId}
          AND b.custody_type <> 'SETTLED' AND s.status IN ('active', 'recovery_required')
      ), 0))::int`;
      const rows = await trx
        .select({
          workLogId: logs.id,
          at: logs.timestamp,
          lineId: logs.lineId,
          skuId: logs.skuId,
          skuName: wmsTables.skus.name,
          skuCode: wmsTables.skus.code,
          quantity: logs.quantity,
          toLocationId: logs.toLocationId,
          toLocationCode: wmsTables.locations.code,
          shelfInput: logs.shelfInput,
          canceledAt: logs.canceledAt,
          onShelf,
        })
        .from(logs)
        .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, logs.skuId))
        .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, logs.toLocationId))
        .where(
          and(
            eq(logs.type, 'PUTAWAY'),
            eq(logs.warehouseId, params.warehouseId),
            sql`(${logs.timestamp} AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date`,
          ),
        )
        .orderBy(desc(logs.timestamp), desc(logs.id));

      return {
        items: rows.map(({ canceledAt, onShelf: shelfQty, lineId, skuId, quantity, toLocationId, ...row }) => ({
          ...row,
          lineId: lineId ?? '',
          skuId: skuId ?? '',
          quantity: quantity ?? 0,
          toLocationId: toLocationId ?? '',
          canceled: canceledAt !== null,
          canCancel: canceledAt === null && shelfQty >= (quantity ?? 0),
        })),
      };
    }, tx);
  }

  async listPending(params: PendingQuery, tx?: DbTx): Promise<PutawayPendingListDto> {
    const { warehouseId, days, skuIds, originLocationId } = params;
    const scope = createHash('sha256')
      .update(
        JSON.stringify([
          warehouseId.toLowerCase(),
          days ?? null,
          originLocationId?.toLowerCase() ?? null,
          [...new Set(skuIds?.map((id) => id.toLowerCase()))].sort(),
        ]),
      )
      .digest('hex');
    const cursor = params.cursor === undefined ? undefined : decodeCursor(params.cursor, scope, days);
    // Keep the rolling lower bound fixed while paging through a query.
    const since = cursor
      ? cursor.since
      : days === undefined
        ? null
        : new Date(Date.now() - days * DAY_MS).toISOString();

    return this.dbService.run(async (trx) => {
      const filters = [
        sql`ir.status = 'posted'`,
        sql`ir.warehouse_id = ${warehouseId}::uuid`,
        // Include malformed legacy rows even when their pending counter is nonpositive.
        sql`(origin.is_system = true OR ${inboundReceiptInvalidSql})`,
        sql`(${inboundPendingQuantitySql} > 0 OR ${inboundReceiptInvalidSql})`,
        ...(originLocationId ? [sql`irl.origin_location_id = ${originLocationId}::uuid`] : []),
        ...(skuIds !== undefined
          ? [
              skuIds.length
                ? sql`irl.sku_id IN (${sql.join(
                    skuIds.map((id) => sql`${id}::uuid`),
                    sql`, `,
                  )})`
                : sql`false`,
            ]
          : []),
        ...(since ? [sql`ir.occurred_at >= ${since}::timestamptz`] : []),
        ...(cursor ? [sql`(ir.occurred_at, irl.id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)`] : []),
      ];
      const rows = (await trx.execute(sql`
        WITH ${receiptFactsCtes(sql.join(filters, sql` AND `), sql`ORDER BY ir.occurred_at, irl.id LIMIT ${PENDING_LIMIT + 1}`)}
        SELECT * FROM facts ORDER BY "receivedAt", "lineId"
      `)) as unknown as ReceiptFactsRow[];

      const truncated = rows.length > PENDING_LIMIT;
      const limited = truncated ? rows.slice(0, PENDING_LIMIT) : rows;

      const last = limited[limited.length - 1];
      const pageSkuIds = limited.map((row) => row.skuId);
      const imageFileIdsBySku = await readSkuImageFileIds(trx, pageSkuIds);
      const usualBySku = await resolveUsualShelves(trx, pageSkuIds, warehouseId);
      const barcodeBySku = await readPrimaryBarcodes(trx, pageSkuIds);

      return {
        nextCursor: truncated
          ? Buffer.from(
              JSON.stringify({ v: 1, scope, at: last.cursorAt, id: last.lineId, since } satisfies PendingCursor),
            ).toString('base64url')
          : null,
        total: limited.length,
        truncated,
        items: withSkuFacts(
          limited.map((row) => {
            const { canPutaway, putawayBlockReason } = receiptStateFromFacts(row);
            return {
              lineId: row.lineId,
              receiptId: row.receiptId,
              receivedQty: Number(row.quantity),
              source: row.source,
              canPutaway,
              putawayBlockReason,
              skuId: row.skuId,
              productName: row.groupName ?? row.skuName,
              skuName: row.skuName,
              skuCode: row.skuCode,
              pendingQty: Number(row.pendingQty),
              originLocationId: row.originLocationId,
              originLocationCode: row.originLocationCode,
              receivedAt: new Date(row.receivedAt).toISOString(),
            };
          }),
          imageFileIdsBySku,
          usualBySku,
          barcodeBySku,
        ),
      };
    }, tx);
  }
}
