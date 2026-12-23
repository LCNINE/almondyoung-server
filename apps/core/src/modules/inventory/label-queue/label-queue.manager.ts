import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { LABEL_MAX_COPIES } from '@packages/domain-types';
import { wmsTables, wmsSchema, DbTx } from '../schema/inventory.schema';
import { InboundService } from '../inbound/services/inbound.service';
import { InventoryIdempotencyService } from '../core/services/inventory-idempotency.service';
import { warehouseEndpoint } from '../core/services/warehouse-operation-contract';
import { labelQueueLines } from './label-queue.schema';
import { LABEL_QUEUE_DELETE_MESSAGE, type LabelQueueLineDto } from './label-queue.dto';
import { LabelQueueReader } from './label-queue.reader';

export interface LabelQueueAddItem {
  skuId: string;
  copies: number;
  received: boolean;
}

export interface LabelQueueConsumeItem {
  id: string;
  copies: number;
}

export interface LabelQueueExpectedLine {
  id: string;
  copies: number;
}

export interface LabelQueueReceiveInput {
  ids: string[];
  warehouseId: string;
  idempotencyKey: string;
  contractVersion?: number;
  expected?: LabelQueueExpectedLine[];
  shelves?: LabelQueueReceiveShelf[];
}

export interface LabelQueueReceiveShelf {
  id: string;
  locationId: string;
  rememberAsUsual?: boolean;
}

export const LABEL_QUEUE_CHANGED_MESSAGE = '인쇄대기 매수가 바뀌었어요. 목록을 다시 확인해 주세요';

export class LabelQueueChangedError extends ConflictError {
  constructor() {
    super(LABEL_QUEUE_CHANGED_MESSAGE);
  }

  getErrorCode(): string {
    return 'LABEL_QUEUE_CHANGED';
  }
}

export const LABEL_QUEUE_EXPECTED_MESSAGE = '화면 매수(expected)는 입고할 줄(ids)마다 한 번씩 보내야 합니다.';

export function assertExpectedShape(ids: string[], expected: LabelQueueExpectedLine[] | undefined): void {
  if (!expected) return;

  const seen = new Set(expected.map((line) => line.id.toLowerCase()));
  const same = seen.size === expected.length && seen.size === ids.length && ids.every((id) => seen.has(id));

  if (!same) throw new BadRequestError(LABEL_QUEUE_EXPECTED_MESSAGE);
}

export const LABEL_QUEUE_SHELVES_MESSAGE = '선반(shelves)은 입고할 줄(ids)마다 한 번까지만 보낼 수 있습니다.';

export function assertShelvesShape(ids: string[], shelves: LabelQueueReceiveShelf[] | undefined): void {
  if (!shelves) return;

  const chosen = new Set(shelves.map((shelf) => shelf.id.toLowerCase()));
  const valid = chosen.size === shelves.length && [...chosen].every((id) => ids.includes(id));

  if (!valid) throw new BadRequestError(LABEL_QUEUE_SHELVES_MESSAGE);
}

export function assertExpectedLines(
  pending: (LabelQueueExpectedLine & { deleted: boolean })[],
  ids: string[],
  expected: LabelQueueExpectedLine[] | undefined,
): void {
  if (!expected) return;

  const seen = new Map(expected.map((line) => [line.id.toLowerCase(), line.copies]));
  const changed = ids.some((id) => {
    const line = pending.find((row) => row.id === id);

    return !line || line.deleted || seen.get(id) !== line.copies;
  });

  if (changed) throw new LabelQueueChangedError();
}

export const LABEL_QUEUE_RECEIVE_MEMO = '인쇄대기에서 입고';

// ponytail: 인쇄대기 쓰기 전체가 전역 잠금 하나로 줄을 선다. 쓰기가 몰리면 sku 별 잠금으로 바꾼다
export async function lockLabelQueue(trx: DbTx): Promise<void> {
  await trx.execute(sql`select pg_advisory_xact_lock(hashtext('label_queue_lines'))`);
}

@Injectable()
export class LabelQueueManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: LabelQueueReader,
    private readonly inbound: InboundService,
    private readonly idempotency: InventoryIdempotencyService,
  ) {}

  async add(items: LabelQueueAddItem[], tx?: DbTx): Promise<{ added: number }> {
    const merged = new Map<string, LabelQueueAddItem>();
    for (const item of items) {
      const skuId = item.skuId.toLowerCase();
      const key = `${skuId}:${item.received}`;
      const copies = (merged.get(key)?.copies ?? 0) + item.copies;
      merged.set(key, {
        skuId,
        received: item.received,
        copies: item.received ? copies : Math.min(copies, LABEL_MAX_COPIES),
      });
    }
    const values = [...merged.values()];
    if (values.length === 0) return { added: 0 };

    return this.dbService.run(async (trx) => {
      await lockLabelQueue(trx);
      const skuIds = [...new Set(values.map((v) => v.skuId))];
      const { skus } = wmsTables;
      const found = await trx
        .select({ id: skus.id })
        .from(skus)
        .where(and(inArray(skus.id, skuIds), eq(skus.isDeleted, false)));
      const have = new Set(found.map((s) => s.id));
      const missing = skuIds.filter((id) => !have.has(id));
      if (missing.length > 0) {
        throw new BadRequestError(`없는 SKU 입니다: ${missing.join(', ')}`);
      }

      const rows = await trx
        .insert(labelQueueLines)
        .values(values)
        .onConflictDoUpdate({
          target: [labelQueueLines.skuId, labelQueueLines.received],
          set: {
            // 이미 입고한 매수라 상한으로 자르면 그만큼 인쇄되지 않는다. 미입고 줄은 상한에서 멈춘다.
            copies: sql`case when ${labelQueueLines.received} then ${labelQueueLines.copies} + excluded.copies else greatest(${labelQueueLines.copies}, least(${labelQueueLines.copies} + excluded.copies, ${LABEL_MAX_COPIES})) end`,
            updatedAt: sql`now()`,
          },
        })
        .returning({ id: labelQueueLines.id });

      return { added: rows.length };
    }, tx);
  }

  async setCopies(id: string, copies: number, tx?: DbTx): Promise<LabelQueueLineDto> {
    return this.dbService.run(async (trx) => {
      await lockLabelQueue(trx);
      const [updated] = await trx
        .update(labelQueueLines)
        .set({ copies, updatedAt: sql`now()` })
        .where(eq(labelQueueLines.id, id))
        .returning({ id: labelQueueLines.id });
      const line = updated ? await this.reader.get(updated.id, trx) : undefined;
      if (!line) {
        throw new NotFoundError(`인쇄대기 줄을 찾을 수 없습니다: ${id}`);
      }

      return line;
    }, tx);
  }

  async remove(input: { ids?: string[]; all?: boolean }, tx?: DbTx): Promise<{ deleted: number }> {
    const { ids, all } = input;
    if ((ids === undefined) === (all !== true)) {
      throw new BadRequestError(LABEL_QUEUE_DELETE_MESSAGE);
    }

    return this.dbService.run(async (trx) => {
      await lockLabelQueue(trx);
      const query = trx.delete(labelQueueLines);
      const scoped = ids
        ? query.where(
            inArray(
              labelQueueLines.id,
              ids.map((id) => id.toLowerCase()),
            ),
          )
        : query;
      const rows = await scoped.returning({
        id: labelQueueLines.id,
      });

      return { deleted: rows.length };
    }, tx);
  }

  async consume(items: LabelQueueConsumeItem[], tx?: DbTx): Promise<{ consumed: number; removed: number }> {
    const merged = new Map<string, number>();
    for (const item of items) {
      const id = item.id.toLowerCase();
      merged.set(id, (merged.get(id) ?? 0) + item.copies);
    }
    if (merged.size === 0) return { consumed: 0, removed: 0 };

    return this.dbService.run(async (trx) => {
      await lockLabelQueue(trx);
      const locked = await trx
        .select({ id: labelQueueLines.id, copies: labelQueueLines.copies })
        .from(labelQueueLines)
        .where(inArray(labelQueueLines.id, [...merged.keys()]))
        .orderBy(labelQueueLines.id)
        .for('update');

      let consumed = 0;
      let removed = 0;
      for (const line of locked) {
        const id = line.id;
        const copies = merged.get(id) ?? 0;
        consumed += 1;
        if (line.copies <= copies) {
          await trx.delete(labelQueueLines).where(eq(labelQueueLines.id, id));
          removed += 1;
          continue;
        }

        await trx
          .update(labelQueueLines)
          .set({ copies: line.copies - copies, updatedAt: sql`now()` })
          .where(eq(labelQueueLines.id, id));
      }

      return { consumed, removed };
    }, tx);
  }

  async receive(
    input: LabelQueueReceiveInput,
    actorId?: string,
    tx?: DbTx,
  ): Promise<{ received: number; lineIds: string[] }> {
    const ids = [...new Set(input.ids.map((id) => id.toLowerCase()))].sort();
    assertExpectedShape(ids, input.expected);
    assertShelvesShape(ids, input.shelves);
    const shelves = input.shelves && normalizeShelves(input.shelves);
    if (ids.length === 0) return { received: 0, lineIds: [] };

    return this.dbService.run(async (trx) => {
      await lockLabelQueue(trx);
      return this.idempotency.withIdempotency(
        warehouseEndpoint('label-queue.receive', input),
        input.idempotencyKey,
        {
          warehouseId: input.warehouseId.toLowerCase(),
          ids,
          ...(input.expected ? { expected: normalizeExpected(input.expected) } : {}),
          ...(shelves ? { shelves } : {}),
        },
        (inner) => this.receiveLines(inner, ids, input, shelves ?? [], actorId),
        trx,
      );
    }, tx);
  }

  private async assertSeenLines(
    trx: DbTx,
    pending: (LabelQueueExpectedLine & { skuId: string })[],
    ids: string[],
    expected: LabelQueueExpectedLine[],
  ): Promise<void> {
    const { skus } = wmsTables;
    const skuIds = [...new Set(pending.map((line) => line.skuId))];
    const rows =
      skuIds.length === 0
        ? []
        : await trx
            .select({ id: skus.id, deleted: skus.isDeleted })
            .from(skus)
            .where(inArray(skus.id, skuIds))
            .orderBy(skus.id);
    const gone = new Set(rows.filter((row) => row.deleted).map((row) => row.id));

    assertExpectedLines(
      pending.map((line) => ({ ...line, deleted: gone.has(line.skuId) })),
      ids,
      expected,
    );
  }

  private async receiveLines(
    trx: DbTx,
    ids: string[],
    input: LabelQueueReceiveInput,
    shelves: Required<LabelQueueReceiveShelf>[],
    actorId: string | undefined,
  ): Promise<{ received: number; lineIds: string[] }> {
    const { warehouses } = wmsTables;
    const [warehouse] = await trx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(eq(warehouses.id, input.warehouseId))
      .limit(1);
    if (!warehouse) {
      throw new NotFoundError(`창고를 찾을 수 없습니다: ${input.warehouseId}`);
    }

    const pending = await trx
      .select({ id: labelQueueLines.id, skuId: labelQueueLines.skuId, copies: labelQueueLines.copies })
      .from(labelQueueLines)
      .where(and(inArray(labelQueueLines.id, ids), eq(labelQueueLines.received, false)))
      .orderBy(labelQueueLines.id)
      .for('update');
    if (input.expected) await this.assertSeenLines(trx, pending, ids, input.expected);
    if (pending.length === 0) return { received: 0, lineIds: [] };

    const shelfByLine = new Map(
      shelves.map(({ id, locationId, rememberAsUsual }) => [id, { locationId, rememberAsUsual }]),
    );

    await this.inbound.simpleInbound(
      {
        warehouseId: input.warehouseId,
        idempotencyKey: `${input.idempotencyKey}:inbound`,
        contractVersion: input.contractVersion,
        items: pending.map((line) => ({
          skuId: line.skuId,
          quantity: line.copies,
          memo: LABEL_QUEUE_RECEIVE_MEMO,
          ...shelfByLine.get(line.id),
        })),
      },
      trx,
      actorId,
    );

    const lineIds: string[] = [];
    for (const line of pending) {
      const [moved] = await trx
        .insert(labelQueueLines)
        .values({ skuId: line.skuId, received: true, copies: line.copies })
        .onConflictDoUpdate({
          target: [labelQueueLines.skuId, labelQueueLines.received],
          set: {
            // 이미 입고한 매수라 상한으로 자르면 그만큼 인쇄되지 않는다.
            copies: sql`${labelQueueLines.copies} + excluded.copies`,
            updatedAt: sql`now()`,
          },
        })
        .returning({ id: labelQueueLines.id });
      await trx.delete(labelQueueLines).where(eq(labelQueueLines.id, line.id));
      lineIds.push(moved.id);
    }

    return { received: pending.length, lineIds };
  }
}

function normalizeExpected(expected: LabelQueueExpectedLine[]): LabelQueueExpectedLine[] {
  return expected
    .map((line) => ({ id: line.id.toLowerCase(), copies: line.copies }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function normalizeShelves(shelves: LabelQueueReceiveShelf[]): Required<LabelQueueReceiveShelf>[] {
  return shelves
    .map((shelf) => ({
      id: shelf.id.toLowerCase(),
      locationId: shelf.locationId.toLowerCase(),
      rememberAsUsual: shelf.rememberAsUsual === true,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
