import { warehouseEndpoint, warehouseRequest } from '../../core/services/warehouse-operation-contract';
import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { and, eq, sql, gte, lt, lte, desc, inArray } from 'drizzle-orm';
import { SkuCatalogService } from '../../sku-catalog/services/sku-catalog.service';
import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { InventoryIdempotencyService } from '../../core/services/inventory-idempotency.service';
import { SimpleInboundDto, IndividualInboundDto, UpdateInboundLineMemoDto } from '../dto/simple-inbound.dto';
import {
  CancelInboundDto,
  CancelPutawayDto,
  PutawayBatchRequestDto,
  PutawayBatchResponseDto,
  PutawayDisplacedDto,
  PutawayDisplacedResultDto,
  PutawayRequestDto,
  ReturnInboundDto,
  UndoPutawayDto,
  UndoPutawayResponseDto,
} from '../dto/simple-inbound.dto';
import { ArrivalLineInput, InboundReceiptKernel } from '../kernel/inbound-receipt.kernel';
import { InboundReceiptHistoryResponseDto } from '../dto/inbound-response.dto';
import { InboundReceiptLineMapper, InboundReceiptMapper } from '../mappers/inbound.mapper';
import type { InboundReceiptMethod, InboundReceiptStatusFilter } from '../dto/inbound-receipts-query.dto';
import { receiptFactsCtes, ReceiptFactsRow, receiptStateFromFacts } from './inbound-receipt-state.reader';
import { toHistoryCancelBlockReason } from './inbound-receipt-policy';
import { getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { placeName } from '../../shared/location/place-name';
import { InboundReceipt } from '../../schema/inventory.schema';
import { ReplayableDates } from '../../shared/mappers/stored-date';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import { readShelfOccupants } from '../../stock-projection/services/shelf-occupants';
import {
  changeUsualShelf,
  lockSkuShelves,
  rememberInboundShelf,
  rememberInboundShelves,
  restoreUsualShelf,
} from '../../core/services/usual-shelf';

@Injectable()
export class InboundService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly skuCatalogService: SkuCatalogService,
    private readonly eventStore: StockEventStore,
    private readonly idempotency: InventoryIdempotencyService,
    private readonly receiptKernel: InboundReceiptKernel,
  ) {}

  private get db() {
    return this.dbService.db;
  }

  // 입고 라인 메모 수정
  async updateInboundLineMemo(lineId: string, dto: UpdateInboundLineMemoDto, tx?: DbTx) {
    return this.dbService.run(async (tx) => {
      const line = await tx.query.inboundReceiptLines.findFirst({
        where: eq(wmsTables.inboundReceiptLines.id, lineId),
      });
      if (!line) throw new NotFoundException('inbound line not found');
      await tx
        .update(wmsTables.inboundReceiptLines)
        .set({ memo: dto.memo })
        .where(eq(wmsTables.inboundReceiptLines.id, lineId));
      return { success: true };
    }, tx);
  }

  // 간편입고: 지정 창고의 입고기본존에 여러 SKU를 즉시 입고
  async simpleInbound(dto: SimpleInboundDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.simple', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        await this.assertSkusExist(
          dto.items.map((item) => item.skuId),
          tx,
        );
        const received = await this.receiptKernel.recordArrival(
          {
            source: 'direct',
            actorId,
            method: 'simple',
            warehouseId: dto.warehouseId,
            reason: 'simple_inbound',
            lines: this.arrivalLines(dto, warehouseEndpoint('inbound.simple', dto)),
            ...(dto.repeatCheck && { repeatCheck: dto.repeatCheck }),
          },
          tx,
        );
        await this.rememberShelves(dto, tx, actorId);

        return received;
      },
      tx,
      { rememberRejection: true },
    );
  }

  // 전수조사 간편입고: 처리 로직은 동일하나 회차/로그의 method를 구분
  async simpleInboundFullscan(dto: SimpleInboundDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.simple-fullscan', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        await this.assertSkusExist(
          dto.items.map((item) => item.skuId),
          tx,
        );
        const received = await this.receiptKernel.recordArrival(
          {
            source: 'direct',
            actorId,
            method: 'simple_fullscan',
            warehouseId: dto.warehouseId,
            reason: 'simple_inbound_fullscan',
            lines: this.arrivalLines(dto, warehouseEndpoint('inbound.simple-fullscan', dto)),
            ...(dto.repeatCheck && { repeatCheck: dto.repeatCheck }),
          },
          tx,
        );
        await this.rememberShelves(dto, tx, actorId);

        return received;
      },
      tx,
      dto.repeatCheck && { rememberRejection: true },
    );
  }

  // 개별입고: 단일 SKU를 지정 로케이션(옵션, 없으면 기본입고존)으로 입고
  async individualInbound(dto: IndividualInboundDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.individual', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        await this.assertSkusExist([dto.skuId], tx);
        const { receipt, lines } = await this.receiptKernel.recordArrival(
          {
            source: 'direct',
            actorId,
            method: 'individual',
            warehouseId: dto.warehouseId,
            locationId: dto.locationId ?? null,
            reason: 'individual_inbound',
            // 개별입고의 현행 이벤트 키는 순번이 없다 — 문자열을 그대로 보존한다.
            lines: [
              {
                skuId: dto.skuId,
                quantity: dto.quantity,
                memo: dto.memo,
                eventKey: `${warehouseEndpoint('inbound.individual', dto)}:${dto.idempotencyKey}`,
              },
            ],
          },
          tx,
        );
        return { receipt, line: lines[0] };
      },
      tx,
    );
  }

  private arrivalLines(dto: SimpleInboundDto, endpoint: string): ArrivalLineInput[] {
    return dto.items.map((item, i) => ({
      skuId: item.skuId,
      quantity: item.quantity,
      memo: item.memo,
      eventKey: `${endpoint}:${dto.idempotencyKey}:${i}`,
      ...(item.locationId ? { locationId: item.locationId } : {}),
    }));
  }

  private async rememberShelves(dto: SimpleInboundDto, tx: DbTx, actorId: string | undefined): Promise<void> {
    const lines = dto.items.flatMap(({ skuId, locationId, rememberAsUsual }) =>
      rememberAsUsual === true && locationId ? [{ skuId, locationId }] : [],
    );

    await rememberInboundShelves(tx, lines, dto.warehouseId, actorId);
  }

  /** 입고 전 SKU 존재 확인 — 현행 404 계약(`SKU ${id} not found`)을 유지한다. */
  private async assertSkusExist(skuIds: string[], tx: DbTx): Promise<void> {
    for (const skuId of skuIds) {
      const sku = await this.skuCatalogService.findById(skuId, tx);
      if (!sku) throw new NotFoundException(`SKU ${skuId} not found`);
    }
  }

  // 회차별 입고내역 조회 — 페이지는 헤더 기준, 선택된 회차는 전체 라인을 반환한다.
  async listInboundReceipts(
    params: {
      skuId?: string;
      warehouseId?: string;
      receiptId?: string;
      method?: InboundReceiptMethod;
      status?: InboundReceiptStatusFilter;
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    },
    tx?: DbTx,
  ): Promise<InboundReceiptHistoryResponseDto> {
    const { skuId, warehouseId, receiptId, method, status, startDate, endDate, limit = 50, offset = 0 } = params;
    if (receiptId && !warehouseId) {
      throw new BadRequestException('warehouseId is required when filtering by receiptId');
    }
    const serverTime = new Date();
    return this.dbService.run(async (tx) => {
      const receiptIdsForSku = skuId
        ? tx
            .select({ id: wmsTables.inboundReceiptLines.receiptId })
            .from(wmsTables.inboundReceiptLines)
            .where(eq(wmsTables.inboundReceiptLines.skuId, skuId))
        : undefined;
      const receiptWhere = and(
        status === 'all' ? undefined : eq(wmsTables.inboundReceipts.status, status ?? 'posted'),
        warehouseId ? eq(wmsTables.inboundReceipts.warehouseId, warehouseId) : undefined,
        receiptId ? eq(wmsTables.inboundReceipts.id, receiptId) : undefined,
        method ? eq(wmsTables.inboundReceipts.method, method) : undefined,
        receiptIdsForSku ? inArray(wmsTables.inboundReceipts.id, receiptIdsForSku) : undefined,
        startDate ? gte(wmsTables.inboundReceipts.occurredAt, new Date(`${startDate}T00:00:00+09:00`)) : undefined,
        endDate
          ? lt(
              wmsTables.inboundReceipts.occurredAt,
              new Date(new Date(`${endDate}T00:00:00+09:00`).getTime() + 86_400_000),
            )
          : undefined,
      );

      // Header page, line counters, origin ledger and custody share ONE statement snapshot,
      // including when propagating a caller-owned READ COMMITTED transaction.
      const receiptJson = sql`jsonb_build_object(${sql.join(
        Object.entries(getTableColumns(wmsTables.inboundReceipts)).flatMap(([key, column]) => [
          sql`${sql.raw("'" + key + "'")}`,
          sql`r.${sql.identifier(column.name)}`,
        ]),
        sql`, `,
      )})`;
      const rows = (await tx.execute(sql`
        WITH matching_receipts AS (
          SELECT * FROM ${wmsTables.inboundReceipts} WHERE ${receiptWhere ?? sql`true`}
        ), receipt_page AS (
          SELECT * FROM matching_receipts ORDER BY occurred_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}
        ), ${receiptFactsCtes(sql`irl.receipt_id IN (SELECT id FROM receipt_page)`)}
        SELECT (SELECT count(*)::int FROM matching_receipts) AS total,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'receipt', ${receiptJson},
            'actorId', (SELECT j.actor_id FROM ${wmsTables.stockJournals} j WHERE j.id = r.journal_id),
            'lines', COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY f."createdAt", f."lineId")
              FROM facts f WHERE f."receiptId" = r.id), '[]'::jsonb)
          ) ORDER BY r.occurred_at DESC, r.id DESC) FROM receipt_page r), '[]'::jsonb) AS items
      `)) as unknown as {
        total: number;
        items: { receipt: ReplayableDates<InboundReceipt>; actorId: string | null; lines: ReceiptFactsRow[] }[];
      }[];
      return {
        serverTime: serverTime.toISOString(),
        total: rows[0].total,
        items: rows[0].items.map(({ receipt, actorId, lines }) => ({
          ...InboundReceiptMapper.toBaseDto(receipt),
          actorId: actorId ?? null,
          lines: lines.map((row) => {
            const state = receiptStateFromFacts(row);
            return {
              ...InboundReceiptLineMapper.toDto({ ...row, id: row.lineId }),
              skuCode: row.skuCode,
              skuName: row.skuName,
              groupName: row.groupName ?? null,
              originLocationCode: row.originLocationCode,
              isStagingOrigin: row.isStagingOrigin,
              pendingQty: state.pendingQty,
              canPutaway: state.canPutaway,
              putawayBlockReason: state.putawayBlockReason,
              canCancel: state.canCancel,
              cancelBlockReason: toHistoryCancelBlockReason(state.cancelBlockReason),
              cancelableQty: state.cancelableQty,
              returnableQty: state.returnableQty,
              inboundShipmentBox:
                row.inboundShipmentId &&
                row.inboundShipmentName &&
                row.inboundShipmentBoxId &&
                row.inboundShipmentBoxLabel
                  ? {
                      shipmentId: row.inboundShipmentId,
                      shipmentName: row.inboundShipmentName,
                      boxId: row.inboundShipmentBoxId,
                      boxLabel: row.inboundShipmentBoxLabel,
                    }
                  : null,
            };
          }),
        })),
      };
    }, tx);
  }

  // 입고 작업 타임라인 조회
  async listInboundWorkLogs(
    params: {
      receiptId?: string;
      warehouseId?: string;
      skuId?: string;
      type?: 'INBOUND' | 'PUTAWAY' | 'RETURN' | 'CANCEL';
      method?: 'individual' | 'simple' | 'simple_fullscan' | 'planned';
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    },
    tx?: DbTx,
  ) {
    const { receiptId, warehouseId, skuId, type, method, startDate, endDate, limit = 100, offset = 0 } = params;

    return this.dbService.run(async (trx) => {
      const from = alias(wmsTables.locations, 'from_location');
      const to = alias(wmsTables.locations, 'to_location');
      const logs = await trx
        .select({
          id: wmsTables.inboundWorkLogs.id,
          type: wmsTables.inboundWorkLogs.type,
          timestamp: wmsTables.inboundWorkLogs.timestamp,
          receiptId: wmsTables.inboundWorkLogs.receiptId,
          lineId: wmsTables.inboundWorkLogs.lineId,
          skuId: wmsTables.inboundWorkLogs.skuId,
          warehouseId: wmsTables.inboundWorkLogs.warehouseId,
          fromLocationId: wmsTables.inboundWorkLogs.fromLocationId,
          toLocationId: wmsTables.inboundWorkLogs.toLocationId,
          quantity: wmsTables.inboundWorkLogs.quantity,
          method: wmsTables.inboundWorkLogs.method,
          reason: wmsTables.inboundWorkLogs.reason,
          eventId: wmsTables.inboundWorkLogs.eventId,
          canceledAt: wmsTables.inboundWorkLogs.canceledAt,
          skuName: wmsTables.skus.name,
          fromLocationName: placeName(from),
          toLocationName: placeName(to),
        })
        .from(wmsTables.inboundWorkLogs)
        .leftJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.inboundWorkLogs.skuId))
        .leftJoin(from, eq(from.id, wmsTables.inboundWorkLogs.fromLocationId))
        .leftJoin(to, eq(to.id, wmsTables.inboundWorkLogs.toLocationId))
        .where(
          and(
            receiptId ? eq(wmsTables.inboundWorkLogs.receiptId, receiptId) : undefined,
            warehouseId ? eq(wmsTables.inboundWorkLogs.warehouseId, warehouseId) : undefined,
            skuId ? eq(wmsTables.inboundWorkLogs.skuId, skuId) : undefined,
            type ? eq(wmsTables.inboundWorkLogs.type, type) : undefined,
            method ? eq(wmsTables.inboundWorkLogs.method, method) : undefined,
            startDate ? gte(wmsTables.inboundWorkLogs.timestamp, new Date(startDate)) : undefined,
            endDate
              ? lte(wmsTables.inboundWorkLogs.timestamp, new Date(new Date(endDate).setHours(23, 59, 59, 999)))
              : undefined,
          ),
        )
        .orderBy(desc(wmsTables.inboundWorkLogs.timestamp), desc(wmsTables.inboundWorkLogs.id))
        .limit(limit)
        .offset(offset);

      return { total: logs.length, items: logs };
    }, tx);
  }

  // 집계 입고현황: 라인 단위 결과 + 확정수량(취소/회송 반영)
  async listInboundStatus(
    params: {
      skuId?: string;
      warehouseId?: string;
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    },
    tx?: DbTx,
  ) {
    const { skuId, warehouseId, startDate, endDate, limit = 50, offset = 0 } = params;

    const rows = await this.db
      .select({
        receiptId: wmsTables.inboundReceipts.id,
        lineId: wmsTables.inboundReceiptLines.id,
        occurredAt: wmsTables.inboundReceipts.occurredAt,
        method: wmsTables.inboundReceipts.method,
        warehouseId: wmsTables.inboundReceipts.warehouseId,
        locationId: sql<
          string | null
        >`coalesce(${wmsTables.inboundReceiptLines.originLocationId}, ${wmsTables.inboundReceipts.locationId})`,
        skuId: wmsTables.inboundReceiptLines.skuId,
        qtyReceived: wmsTables.inboundReceiptLines.quantity,
        qtyReturned: wmsTables.inboundReceiptLines.returnedQty,
        qtyCanceled: wmsTables.inboundReceiptLines.canceledQty,
      })
      .from(wmsTables.inboundReceipts)
      .leftJoin(
        wmsTables.inboundReceiptLines,
        eq(wmsTables.inboundReceiptLines.receiptId, wmsTables.inboundReceipts.id),
      )
      .where(
        and(
          eq(wmsTables.inboundReceipts.status, 'posted'),
          warehouseId ? eq(wmsTables.inboundReceipts.warehouseId, warehouseId) : undefined,
          skuId ? eq(wmsTables.inboundReceiptLines.skuId, skuId) : undefined,
          startDate ? gte(wmsTables.inboundReceipts.occurredAt, new Date(startDate)) : undefined,
          endDate
            ? lte(wmsTables.inboundReceipts.occurredAt, new Date(new Date(endDate).setHours(23, 59, 59, 999)))
            : undefined,
        ),
      )
      .orderBy(desc(wmsTables.inboundReceipts.occurredAt))
      .limit(limit)
      .offset(offset);

    const items = rows
      .map(({ qtyCanceled, ...r }) => {
        const confirmed = Math.max(0, (r.qtyReceived ?? 0) - (r.qtyReturned ?? 0) - (qtyCanceled ?? 0));

        return { ...r, confirmedQty: confirmed };
      })
      .filter((r) => r.confirmedQty > 0);

    return { total: items.length, items };
  }

  // 즉시 적치(원위치 → 목적지)
  async putawayFromOrigin(dto: PutawayRequestDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.putaway', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        const journalId = await this.createPutawayJournal(tx, actorId);
        const line = await this.receiptKernel.putaway(
          {
            receiptLineId: dto.lineId,
            toLocationId: dto.toLocationId,
            quantity: dto.quantity,
            shelfInput: dto.shelfInput,
            eventKey: `${warehouseEndpoint('inbound.putaway', dto)}:${dto.idempotencyKey}`,
            journalId,
          },
          tx,
        );
        const usualShelfSet =
          dto.rememberAsUsual === true &&
          (await rememberInboundShelf(tx, line.skuId, dto.toLocationId, line.warehouseId, actorId));
        return { success: true, usualShelfSet, workLogId: line.workLogId };
      },
      tx,
    );
  }

  // 묶음 적치: 같은 상품의 여러 라인을 한 선반으로 — 전부 넣거나 전부 안 넣는다
  async putawayBatchFromOrigin(
    dto: PutawayBatchRequestDto,
    tx?: DbTx,
    actorId?: string,
  ): Promise<PutawayBatchResponseDto> {
    if (new Set(dto.lines.map((line) => line.lineId.toLowerCase())).size !== dto.lines.length) {
      throw new BadRequestError('같은 입고 줄을 두 번 보낼 수 없어요');
    }

    const endpoint = warehouseEndpoint('inbound.putaway_batch', dto);
    const toLocationId = dto.toLocationId.toLowerCase();
    const displaced = this.displacedOf(dto, toLocationId);

    return this.idempotency.withIdempotency(
      endpoint,
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        const journalId = await this.createPutawayJournal(tx, actorId);
        const { skuId, warehouseId, workLogIds } = await this.receiptKernel.putawayLines(
          dto.lines.map((line, i) => ({
            receiptLineId: line.lineId.toLowerCase(),
            toLocationId,
            quantity: line.quantity,
            shelfInput: dto.shelfInput,
            // 원장 키 칸이 128자라 줄 id 대신 순번을 붙인다 — 본문이 같아야 재생되므로 순번도 같다.
            eventKey: `${endpoint}:${dto.idempotencyKey}:${i}`,
            journalId,
          })),
          tx,
          ...(displaced.length > 0
            ? [
                {
                  skuIds: displaced.map((it) => it.skuId),
                  locationIds: [toLocationId, ...displaced.map((it) => it.toLocationId)],
                },
              ]
            : []),
        );

        const shelfIds =
          displaced.length > 0
            ? await lockSkuShelves(tx, [skuId, ...displaced.map((it) => it.skuId)])
            : new Map<string, string | null>();
        const usualHere = await this.assertStillDisplaceable(tx, { skuId, warehouseId, toLocationId, displaced });

        const usualShelfSet =
          dto.rememberAsUsual === true && (await rememberInboundShelf(tx, skuId, toLocationId, warehouseId, actorId));
        const moved: PutawayDisplacedResultDto[] = [];

        for (const [i, item] of displaced.entries()) {
          moved.push(
            await this.moveAside(tx, item, {
              warehouseId,
              fromLocationId: toLocationId,
              eventKey: `${endpoint}:${dto.idempotencyKey}:m${i}`,
              journalId,
              actorId,
              isUsualHere: usualHere.has(item.skuId),
              previousShelfId: shelfIds.get(item.skuId) ?? null,
            }),
          );
        }

        return { success: true, usualShelfSet, workLogIds, ...(moved.length > 0 && { displaced: moved }) };
      },
      tx,
      displaced.length > 0 ? { rememberRejection: true } : undefined,
    );
  }

  /** 여러 작업이 같은 상품들을 반대 순서로 잠그지 않게 상품 순서로 놓는다. */
  private displacedOf(dto: PutawayBatchRequestDto, shelfId: string): PutawayDisplacedDto[] {
    const displaced = (dto.displaced ?? [])
      .map((it) => ({ ...it, skuId: it.skuId.toLowerCase(), toLocationId: it.toLocationId.toLowerCase() }))
      .sort((a, b) => a.skuId.localeCompare(b.skuId));

    if (new Set(displaced.map((it) => it.skuId)).size !== displaced.length) {
      throw new BadRequestError('같은 상품을 두 번 옮길 수 없어요');
    }

    if (displaced.some((it) => it.toLocationId === shelfId)) {
      throw new BadRequestError('지금 있는 선반으로는 옮길 수 없어요');
    }

    if (new Set(displaced.map((it) => it.toLocationId)).size !== displaced.length) {
      throw new BadRequestError('두 상품을 한 선반으로 옮길 수 없어요');
    }

    return displaced;
  }

  /**
   * 선반을 잠근 뒤 다시 읽어, 작업자가 본 그대로인지 확인한다 — 창을 연 사이 다른 상품이 들어왔을 수 있다.
   * 이 선반이 정해진 선반인 상품들을 돌려준다.
   */
  private async assertStillDisplaceable(
    tx: DbTx,
    input: { skuId: string; warehouseId: string; toLocationId: string; displaced: PutawayDisplacedDto[] },
  ): Promise<Set<string>> {
    const { skuId, warehouseId, toLocationId, displaced } = input;

    if (displaced.length === 0) return new Set();

    const shelves = await readShelfOccupants(tx, {
      warehouseId,
      locationIds: [toLocationId, ...displaced.map((it) => it.toLocationId)],
    });
    const byId = new Map(shelves.map((shelf) => [shelf.locationId, shelf]));
    const others = (byId.get(toLocationId)?.products ?? []).filter((it) => it.skuId !== skuId);
    const quantities = new Map(others.map((it) => [it.skuId, it.quantity]));

    if (others.length !== displaced.length || displaced.some((it) => !quantities.has(it.skuId))) {
      throw new ConflictError('선반에 있는 상품이 달라졌어요. 확인하고 다시 해 주세요');
    }

    if (displaced.some((it) => quantities.get(it.skuId) !== it.quantity)) {
      throw new ConflictError('수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요');
    }

    for (const item of displaced) {
      const target = byId.get(item.toLocationId);
      const isOwn = target?.products.some((it) => it.skuId === item.skuId && it.isUsual);

      if (target && !isOwn && target.products.some((it) => it.skuId !== item.skuId)) {
        throw new ConflictError(`${target.locationCode}에도 다른 상품이 있어요. 빈 선반을 찍어 주세요`);
      }
    }

    return new Set(others.filter((it) => it.isUsual).map((it) => it.skuId));
  }

  /** 자리에 있던 상품을 옮긴다. 정해진 선반은 그 자리였을 때만 따라 바꾸고, 없던 상품은 새 선반을 기억한다. */
  private async moveAside(
    tx: DbTx,
    { skuId, toLocationId, quantity }: PutawayDisplacedDto,
    at: {
      warehouseId: string;
      fromLocationId: string;
      eventKey: string;
      journalId: string;
      actorId: string | undefined;
      isUsualHere: boolean;
      previousShelfId: string | null;
    },
  ): Promise<PutawayDisplacedResultDto> {
    const { warehouseId, fromLocationId, actorId } = at;
    const { eventId } = await this.receiptKernel.moveAside(
      {
        skuId,
        warehouseId,
        fromLocationId,
        toLocationId,
        quantity,
        eventKey: at.eventKey,
        journalId: at.journalId,
      },
      tx,
    );
    const usualShelfChanged = at.isUsualHere
      ? await changeUsualShelf(tx, { skuId, warehouseId, locationId: toLocationId, actorId: actorId ?? '' })
      : await rememberInboundShelf(tx, skuId, toLocationId, warehouseId, actorId);

    return { skuId, toLocationId, eventId, usualShelfChanged, previousShelfId: at.previousShelfId };
  }

  /** 묶음 적치를 통째로 되돌린다. 무엇을 되돌릴지는 화면이 아니라 그 적치가 저장해 둔 응답에서 읽는다. */
  async undoPutaway(dto: UndoPutawayDto, tx?: DbTx, actorId?: string): Promise<UndoPutawayResponseDto> {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.putaway_undo', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        const puts: PutawayBatchResponseDto[] = [];

        for (const key of new Set(dto.putawayKeys)) {
          const saved = await this.idempotency.readResponse<PutawayBatchResponseDto>(
            warehouseEndpoint('inbound.putaway_batch', dto),
            key,
            tx,
          );

          if (!saved) throw new NotFoundError('되돌릴 적치를 찾을 수 없어요');

          puts.push(saved);
        }

        const logs = wmsTables.inboundWorkLogs;
        const workLogIds = puts.flatMap((put) => put.workLogIds);
        const displaced = puts.flatMap((put) => put.displaced ?? []);
        const movedEventIds = displaced.flatMap(({ eventId }) => (eventId ? [eventId] : []));
        const putLogs = await tx
          .select({ id: logs.id, eventId: logs.eventId, skuId: logs.skuId, toLocationId: logs.toLocationId })
          .from(logs)
          .where(inArray(logs.id, workLogIds));

        await withStockEventEdits(
          tx,
          {
            eventIds: [...putLogs.flatMap(({ eventId }) => (eventId ? [eventId] : [])), ...movedEventIds],
            work: '적치 취소',
            actorId,
          },
          () =>
            this.receiptKernel.undoPutaways(
              { workLogIds, movedEventIds, actorId: actorId && UUID_PATTERN.test(actorId) ? actorId : undefined },
              tx,
            ),
        );

        const remembered = puts.flatMap((put) => {
          const log = put.usualShelfSet ? putLogs.find((it) => it.id === put.workLogIds[0]) : undefined;

          return log?.skuId && log.toLocationId ? [{ skuId: log.skuId, from: log.toLocationId, to: null }] : [];
        });
        const shelves = [
          ...remembered,
          ...displaced
            .filter((it) => it.usualShelfChanged)
            .map((it) => ({ skuId: it.skuId, from: it.toLocationId, to: it.previousShelfId })),
        ];

        if (shelves.length > 0) {
          await lockSkuShelves(
            tx,
            shelves.map((it) => it.skuId),
          );
        }

        for (const shelf of shelves) {
          await restoreUsualShelf(tx, { ...shelf, actorId });
        }

        return { success: true };
      },
      tx,
      { rememberRejection: true },
    );
  }

  private async createPutawayJournal(tx: DbTx, actorId: string | undefined): Promise<string> {
    const [journal] = await tx
      .insert(wmsTables.stockJournals)
      .values({ sourceType: 'putaway', actorId: actorId && UUID_PATTERN.test(actorId) ? actorId : null })
      .returning();

    return journal.id;
  }

  // 적치 취소
  async cancelPutaway(dto: CancelPutawayDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.putaway_cancel', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        const logs = wmsTables.inboundWorkLogs;
        const [log] = await tx.select({ eventId: logs.eventId }).from(logs).where(eq(logs.id, dto.workLogId)).limit(1);

        await withStockEventEdits(tx, { eventIds: log?.eventId ? [log.eventId] : [], work: '적치 취소', actorId }, () =>
          this.receiptKernel.cancelPutaway(
            { workLogId: dto.workLogId, actorId: actorId && UUID_PATTERN.test(actorId) ? actorId : undefined },
            tx,
          ),
        );

        return { success: true, workLogId: dto.workLogId };
      },
      tx,
    );
  }

  // 회송
  async returnInbound(dto: ReturnInboundDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.return', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        await this.receiptKernel.returnLine(
          {
            receiptLineId: dto.lineId,
            quantity: dto.quantity,
            reason: dto.reason,
            eventKey: `${warehouseEndpoint('inbound.return', dto)}:${dto.idempotencyKey}`,
            expectedWarehouseId: dto.expectedWarehouseId,
          },
          tx,
        );
        return { success: true };
      },
      tx,
    );
  }

  // 입고취소
  async cancelInbound(dto: CancelInboundDto, tx?: DbTx, actorId?: string) {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('inbound.cancel', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (tx) => {
        const lines = wmsTables.inboundReceiptLines;
        const [line] = await tx.select({ eventId: lines.eventId }).from(lines).where(eq(lines.id, dto.lineId)).limit(1);

        await withStockEventEdits(
          tx,
          { eventIds: line?.eventId ? [line.eventId] : [], work: '입고 취소', actorId, lastEditId: dto.lastEditId },
          () =>
            this.receiptKernel.cancelLine(
              {
                receiptLineId: dto.lineId,
                quantity: dto.quantity,
                eventKey: `${warehouseEndpoint('inbound.cancel', dto)}:${dto.idempotencyKey}`,
                expectedWarehouseId: dto.expectedWarehouseId,
                expected: { source: 'direct' },
              },
              tx,
            ),
        );

        return { success: true };
      },
      tx,
    );
  }

  // 입고 실적 조회
  async getInboundHistory(skuId?: string, warehouseId?: string, days: number = 30) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    // 이벤트 스토어에서 입고 이벤트 조회
    const events = await this.eventStore.getEventHistory(
      skuId, // skuId 없으면 전체 조회
      warehouseId,
      startDate.toISOString().split('T')[0],
      new Date().toISOString().split('T')[0],
    );

    // 입고 관련 이벤트만 필터링 (transitionType=RECEIVE)
    const inboundEvents = events.filter((e) => e.transitionType === 'RECEIVE');

    // 일별 집계
    const dailyStats: Record<string, { quantity: number; events: number }> = {};

    inboundEvents.forEach((event) => {
      const date = new Date(event.occurredAt).toISOString().split('T')[0];
      if (!dailyStats[date]) {
        dailyStats[date] = { quantity: 0, events: 0 };
      }
      dailyStats[date].quantity += event.quantity;
      dailyStats[date].events += 1;
    });

    return {
      period: `Last ${days} days`,
      totalInboundQuantity: inboundEvents.reduce((sum, e) => sum + e.quantity, 0),
      totalInboundEvents: inboundEvents.length,
      domesticInbounds: 0,
      overseasInbounds: 0,
      returnInbounds: 0,
      dailyStats,
      recentEvents: inboundEvents.slice(0, 10), // 최근 10건
    };
  }

  // 입고 검수 (바코드 스캔)
  async verifyInboundByBarcode(barcode: string, expectedSkuId?: string) {
    // 바코드로 SKU 조회
    const skuBarcode = await this.db.query.skuBarcodes.findFirst({
      where: eq(wmsTables.skuBarcodes.barcode, barcode),
    });

    if (!skuBarcode) {
      throw new NotFoundException(`바코드 ${barcode}에 해당하는 SKU를 찾을 수 없습니다.`);
    }

    // SKU 정보 별도 조회
    const sku = await this.db.query.skus.findFirst({
      where: eq(wmsTables.skus.id, skuBarcode.skuId),
    });

    // 예상 SKU와 다른 경우
    if (expectedSkuId && skuBarcode.skuId !== expectedSkuId) {
      throw new BadRequestException(`스캔한 SKU(${sku?.code})가 예상 SKU와 다릅니다.`);
    }

    return {
      skuId: skuBarcode.skuId,
      skuCode: sku?.code,
      skuName: sku?.name,
      barcode: skuBarcode.barcode,
      isPrimary: skuBarcode.isPrimary,
      packingUnit: skuBarcode.packingUnit,
    };
  }
}
