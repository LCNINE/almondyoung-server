import { warehouseEndpoint, warehouseRequest } from '../../core/services/warehouse-operation-contract';
import { Injectable, BadRequestException, ConflictException } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { wmsTables, wmsSchema, DbTx, MovementJobLine, MovementJob } from '../../schema/inventory.schema';
import { MoveBatchDto, MoveLineDto } from '../dto/move-batch.dto';
import { ShelfHistoryResponseDto } from '../dto/shelf-history.dto';
import {
  ChangeUsualShelfDto,
  ChangeUsualShelfResponseDto,
  POSTGRES_INTEGER_MAX,
  UsualShelfMoveDto,
} from '../dto/usual-shelf.dto';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { InventoryIdempotencyService } from '../../core/services/inventory-idempotency.service';
import { and, desc, eq, gt, gte, inArray, ne } from 'drizzle-orm';
import { destinationIssue } from '../../shared/policies/location-work-policy';
import { lockWorkLocations } from '../../shared/locks/location-work-lock';
import { acquireStockAvailabilityLocks } from '../../shared/locks/stock-availability-lock';
import { changeUsualShelf, rememberInboundShelves } from '../../core/services/usual-shelf';
import { lockProductVariantsForSkus } from '../../product-sellable-quantity/services/product-variant-lock';
import { readShelfHistory, ShelfHistoryQuery } from './shelf-history.reader';

interface MoveLinesInput {
  warehouseId: string;
  lines: MoveLineDto[];
  occurredAt?: string;
  memo?: string;
  actorId?: string;
  /** 기억한 선반의 내역에 남길 작업자 — 인증된 사용자만. */
  rememberActorId?: string;
  eventKeyPrefix: string;
  requireNewEvent?: true;
}

interface MoveLinesResult {
  job: MovementJob;
  lines: MovementJobLine[];
  usualShelfSkuIds?: string[];
}

function assertTotalFits(lines: readonly { quantity: number }[]): void {
  if (lines.reduce((sum, line) => sum + line.quantity, 0) > POSTGRES_INTEGER_MAX) {
    throw new BadRequestError('옮길 수량이 너무 많아요. 수량을 확인해 주세요');
  }
}

@Injectable()
export class MovementService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly stockEventStore: StockEventStore,
    private readonly idempotency: InventoryIdempotencyService,
  ) {}

  private get db() {
    return this.dbService.db;
  }

  async moveImmediately(dto: MoveBatchDto, authenticatedActorId?: string): Promise<MoveLinesResult> {
    const actorId = dto.contractVersion === 2 ? authenticatedActorId : dto.actorId;

    // 트랜잭션: 저널→이벤트/원장→작업헤더/라인/로그
    return this.idempotency.withIdempotency(
      warehouseEndpoint('movement.move', dto),
      dto.idempotencyKey,
      warehouseRequest(dto, authenticatedActorId),
      async (tx) =>
        this.moveLines(tx, {
          warehouseId: dto.warehouseId,
          lines: dto.lines,
          occurredAt: dto.occurredAt,
          memo: dto.memo,
          actorId,
          rememberActorId: authenticatedActorId,
          eventKeyPrefix: `${warehouseEndpoint('movement.move', dto)}:${dto.idempotencyKey}`,
        }),
    );
  }

  /** 같은 창고 안에서 줄마다 물건을 옮기고 저널·이벤트·작업 기록을 남긴다. */
  private async moveLines(tx: DbTx, input: MoveLinesInput): Promise<MoveLinesResult> {
    const { warehouseId, memo, actorId } = input;

    if (!input.lines?.length) throw new BadRequestException('lines required');

    assertTotalFits(input.lines);

    // 기본 유효성: 동일 창고, 동일 로케이션 금지, 수량>0
    const locations = await tx
      .select({ id: wmsTables.locations.id, warehouseId: wmsTables.locations.warehouseId })
      .from(wmsTables.locations)
      .where(
        inArray(
          wmsTables.locations.id,
          input.lines.flatMap((line) => [line.fromLocationId, line.toLocationId]),
        ),
      );
    const locMap = new Map(locations.map((l) => [l.id, l] as const));

    // SKU 존재 검증
    const skuIds = Array.from(new Set(input.lines.map((l) => l.skuId)));
    const skus = await tx
      .select({ id: wmsTables.skus.id })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, skuIds));
    if (skus.length !== skuIds.length) {
      throw new BadRequestException('one or more skuId not found');
    }

    for (const line of input.lines) {
      if (line.fromLocationId === line.toLocationId) {
        throw new BadRequestException('from/to locations must be different');
      }
      const from = locMap.get(line.fromLocationId);
      const to = locMap.get(line.toLocationId);
      if (!from || !to) throw new BadRequestException('invalid location id in lines');
      if (from.warehouseId !== warehouseId || to.warehouseId !== warehouseId) {
        throw new BadRequestException('all locations must belong to provided warehouseId');
      }
      if (line.quantity <= 0) throw new BadRequestException('quantity must be positive');
    }

    // createEvent takes the same advisory lock as its final removal guard.
    // Claim every source pair in canonical order up front so two multi-line
    // moves submitted in opposite SKU order cannot deadlock mid-job.
    await acquireStockAvailabilityLocks(
      tx,
      input.lines.map((line) => ({ skuId: line.skuId, warehouseId })),
    );
    await lockProductVariantsForSkus(
      tx,
      input.lines.map((line) => line.skuId),
    );

    const lockedLocations = await lockWorkLocations(
      tx,
      input.lines.flatMap((line) => [line.fromLocationId, line.toLocationId]),
    );
    for (const line of input.lines) {
      const from = lockedLocations.get(line.fromLocationId);
      const to = lockedLocations.get(line.toLocationId);
      // Repeat existence/warehouse checks against the locked rows, never the preliminary read.
      if (!from || !to) throw new BadRequestException('invalid location id in lines');
      if (from.warehouseId !== warehouseId || to.warehouseId !== warehouseId) {
        throw new BadRequestException('all locations must belong to provided warehouseId');
      }
      if (
        destinationIssue({
          purpose: 'movement',
          warehouseId,
          sourceLocationId: line.fromLocationId,
          destination: to,
        }) === 'INACTIVE'
      ) {
        throw new ConflictException({
          code: 'MOVEMENT_DESTINATION_INACTIVE',
          message: '도착 위치가 비활성 상태입니다. 활성 위치를 다시 선택하세요.',
        });
      }
    }

    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    const [journal] = await tx
      .insert(wmsTables.stockJournals)
      .values({
        sourceType: 'MOVEMENT',
        actorId,
      })
      .returning();

    const [job] = await tx
      .insert(wmsTables.movementJobs)
      .values({
        warehouseId,
        occurredAt,
        journalId: journal.id,
        actorId,
        memo,
        totalQuantity: input.lines.reduce((s, l) => s + l.quantity, 0),
      })
      .returning();

    const lineOutputs: MovementJobLine[] = [];
    for (const [i, line] of input.lines.entries()) {
      // 음수 방지: from 그레인 수량 확인(간단 체크)
      const [fromQtyRow] = await tx
        .select({ qty: wmsTables.stockLedgers.qty })
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, line.skuId),
            eq(wmsTables.stockLedgers.warehouseId, warehouseId),
            eq(wmsTables.stockLedgers.locationId, line.fromLocationId),
            eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          ),
        )
        .limit(1);
      const fromQty = fromQtyRow?.qty ?? 0;
      if (fromQty < line.quantity) {
        throw new BadRequestException('insufficient quantity at from location');
      }

      const event = await this.stockEventStore.createEvent(
        {
          journalId: journal.id,
          skuId: line.skuId,
          fromWarehouseId: warehouseId,
          fromLocationId: line.fromLocationId,
          toWarehouseId: warehouseId,
          toLocationId: line.toLocationId,
          fromState: 'ON_HAND',
          toState: 'ON_HAND',
          transitionType: 'MOVE',
          quantity: line.quantity,
          occurredAt,
          reason: line.memo ?? memo ?? undefined,
          idempotencyKey: `${input.eventKeyPrefix}:${i}`,
          requireNewEvent: input.requireNewEvent,
        },
        tx,
      );

      const [jobLine] = await tx
        .insert(wmsTables.movementJobLines)
        .values({
          jobId: job.id,
          skuId: line.skuId,
          quantity: line.quantity,
          fromLocationId: line.fromLocationId,
          toLocationId: line.toLocationId,
          eventId: event?.id,
          memo: line.memo,
        })
        .returning();

      await tx.insert(wmsTables.movementWorkLogs).values({
        type: 'MOVE',
        jobId: job.id,
        lineId: jobLine.id,
        skuId: line.skuId,
        warehouseId,
        fromLocationId: line.fromLocationId,
        toLocationId: line.toLocationId,
        quantity: line.quantity,
        eventId: event?.id,
        reason: line.memo ?? memo,
      });

      lineOutputs.push(jobLine);
    }

    const remembered = await rememberInboundShelves(
      tx,
      input.lines
        .filter((line) => line.rememberAsUsual === true)
        .map((line) => ({ skuId: line.skuId, locationId: line.toLocationId })),
      warehouseId,
      input.rememberActorId,
    );

    return {
      job,
      lines: lineOutputs,
      usualShelfSkuIds: skuIds.filter((skuId) => remembered.has(skuId)),
    };
  }

  /** 이 창고에서의 정해진 선반을 바꾸고, 고른 재고를 같은 트랜잭션에서 새 선반으로 옮긴다. */
  async changeUsualShelf(dto: ChangeUsualShelfDto, actorId: string, tx?: DbTx): Promise<ChangeUsualShelfResponseDto> {
    const skuId = dto.skuId.toLowerCase();
    const warehouseId = dto.warehouseId.toLowerCase();
    const toLocationId = dto.toLocationId.toLowerCase();
    const moves = dto.moves.map((move) => ({ ...move, fromLocationId: move.fromLocationId.toLowerCase() }));
    const fromLocationIds = moves.map((move) => move.fromLocationId);

    if (new Set(fromLocationIds).size !== moves.length) {
      throw new BadRequestError('같은 선반을 두 번 보낼 수 없어요');
    }

    if (fromLocationIds.includes(toLocationId)) {
      throw new BadRequestError('지금 있는 선반으로는 옮길 수 없어요');
    }

    assertTotalFits(moves);

    const endpoint = warehouseEndpoint('movement.usual-shelf', dto);

    return this.idempotency.withIdempotency(
      endpoint,
      dto.idempotencyKey,
      warehouseRequest(dto, actorId),
      async (trx) => {
        await this.assertSkuExists(trx, skuId);

        if (moves.length > 0) {
          await acquireStockAvailabilityLocks(trx, [{ skuId, warehouseId }]);
          await lockProductVariantsForSkus(trx, [skuId]);
        }

        const toCode = await this.lockShelvesToChange(trx, { warehouseId, toLocationId, fromLocationIds });

        if (moves.length > 0) {
          await this.assertAllStockChosen(trx, { skuId, warehouseId, toLocationId, moves });
          await this.moveLines(trx, {
            warehouseId,
            lines: moves.map((move) => ({ ...move, skuId, toLocationId })),
            actorId: UUID_PATTERN.test(actorId) ? actorId : undefined,
            eventKeyPrefix: `${endpoint}:${dto.idempotencyKey}`,
            requireNewEvent: true,
          });
        }

        const changed = await changeUsualShelf(trx, { skuId, warehouseId, locationId: toLocationId, actorId });

        if (!changed && moves.length === 0) {
          throw new ConflictError('이미 정해진 선반이에요');
        }

        return { changed, movedQuantity: moves.reduce((sum, move) => sum + move.quantity, 0), toCode };
      },
      tx,
      { rememberRejection: true },
    );
  }

  getShelfHistory(query: ShelfHistoryQuery, tx?: DbTx): Promise<ShelfHistoryResponseDto> {
    return this.dbService.run((trx) => readShelfHistory(trx, query), tx);
  }

  private async assertSkuExists(tx: DbTx, skuId: string): Promise<void> {
    const [sku] = await tx.select({ id: wmsTables.skus.id }).from(wmsTables.skus).where(eq(wmsTables.skus.id, skuId));

    if (!sku) {
      throw new NotFoundError('상품을 찾을 수 없어요');
    }
  }

  /** 창은 보이는 재고를 모두 옮기거나 하나도 옮기지 않는다 — 읽은 뒤 늘었거나 새로 생긴 재고가 옛 선반에 남지 않게 한다. */
  private async assertAllStockChosen(
    tx: DbTx,
    input: { skuId: string; warehouseId: string; toLocationId: string; moves: UsualShelfMoveDto[] },
  ): Promise<void> {
    const { stockLedgers, locations } = wmsTables;
    const chosen = new Map(input.moves.map((move) => [move.fromLocationId, move.quantity]));
    const stock = await tx
      .select({ locationId: stockLedgers.locationId, quantity: stockLedgers.qty })
      .from(stockLedgers)
      .innerJoin(locations, eq(locations.id, stockLedgers.locationId))
      .where(
        and(
          eq(stockLedgers.skuId, input.skuId),
          eq(stockLedgers.warehouseId, input.warehouseId),
          eq(stockLedgers.stockState, 'ON_HAND'),
          gt(stockLedgers.qty, 0),
          ne(stockLedgers.locationId, input.toLocationId),
          eq(locations.isSystem, false),
        ),
      );

    if (stock.some((row) => (chosen.get(row.locationId) ?? 0) < row.quantity)) {
      throw new ConflictError('수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요');
    }
  }

  private async lockShelvesToChange(
    tx: DbTx,
    input: { warehouseId: string; toLocationId: string; fromLocationIds: string[] },
  ): Promise<string> {
    const locations = await lockWorkLocations(tx, [input.toLocationId, ...input.fromLocationIds]);
    const to = locations.get(input.toLocationId);

    if (!to || to.warehouseId !== input.warehouseId || !to.isActive || to.isSystem) {
      throw new BadRequestError('이 선반으로는 바꿀 수 없어요. 선반을 다시 골라 주세요');
    }

    for (const id of input.fromLocationIds) {
      const from = locations.get(id);

      if (!from || from.warehouseId !== input.warehouseId) {
        throw new BadRequestError('이 창고의 선반에 있는 재고만 옮길 수 있어요');
      }

      if (from.isSystem) {
        throw new BadRequestError('입고존 같은 시스템 자리의 재고는 여기서 옮길 수 없어요');
      }
    }

    return to.code;
  }

  async getJobById(jobId: string) {
    const { movementJobs, movementJobLines } = wmsTables;
    const [job] = await this.db.select().from(movementJobs).where(eq(movementJobs.id, jobId)).limit(1);
    if (!job) throw new BadRequestException('movement job not found');
    const lines = await this.db.select().from(movementJobLines).where(eq(movementJobLines.jobId, jobId));
    return { job, lines };
  }

  async getMovementHistory(params: { skuId?: string; warehouseId?: string; days?: number } = {}) {
    const { skuId, warehouseId, days = 7 } = params;
    const since = new Date();
    since.setDate(since.getDate() - days);

    const { movementWorkLogs } = wmsTables;

    return this.db
      .select()
      .from(movementWorkLogs)
      .where(
        and(
          eq(movementWorkLogs.type, 'MOVE'),
          skuId ? eq(movementWorkLogs.skuId, skuId) : undefined,
          warehouseId ? eq(movementWorkLogs.warehouseId, warehouseId) : undefined,
          gte(movementWorkLogs.timestamp, since),
        ),
      )
      .orderBy(desc(movementWorkLogs.timestamp));
  }
}
