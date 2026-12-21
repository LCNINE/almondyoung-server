import { Injectable } from '@nestjs/common';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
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

export interface LabelQueueReceiveInput {
  ids: string[];
  warehouseId: string;
  idempotencyKey: string;
  contractVersion?: number;
}

export const LABEL_QUEUE_RECEIVE_MEMO = '인쇄대기에서 입고';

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
      merged.set(key, { skuId, received: item.received, copies: Math.min(copies, LABEL_MAX_COPIES) });
    }
    const values = [...merged.keys()].sort().flatMap((key) => merged.get(key) ?? []);
    if (values.length === 0) return { added: 0 };

    return this.dbService.run(async (trx) => {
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

      await trx
        .select({ id: labelQueueLines.id })
        .from(labelQueueLines)
        .where(
          or(...values.map((v) => and(eq(labelQueueLines.skuId, v.skuId), eq(labelQueueLines.received, v.received)))),
        )
        .orderBy(labelQueueLines.id)
        .for('update');

      const rows = await trx
        .insert(labelQueueLines)
        .values(values)
        .onConflictDoUpdate({
          target: [labelQueueLines.skuId, labelQueueLines.received],
          set: {
            copies: sql`least(${labelQueueLines.copies} + excluded.copies, ${LABEL_MAX_COPIES})`,
            updatedAt: sql`now()`,
          },
        })
        .returning({ id: labelQueueLines.id });

      return { added: rows.length };
    }, tx);
  }

  async setCopies(id: string, copies: number, tx?: DbTx): Promise<LabelQueueLineDto> {
    return this.dbService.run(async (trx) => {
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
      const target = ids
        ? inArray(
            labelQueueLines.id,
            ids.map((id) => id.toLowerCase()),
          )
        : undefined;
      const locked = await trx
        .select({ id: labelQueueLines.id })
        .from(labelQueueLines)
        .where(target)
        .orderBy(labelQueueLines.id)
        .for('update');
      if (locked.length === 0) return { deleted: 0 };

      const rows = await trx
        .delete(labelQueueLines)
        .where(
          inArray(
            labelQueueLines.id,
            locked.map((line) => line.id),
          ),
        )
        .returning({ id: labelQueueLines.id });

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
    if (ids.length === 0) return { received: 0, lineIds: [] };

    return this.idempotency.withIdempotency(
      warehouseEndpoint('label-queue.receive', input),
      input.idempotencyKey,
      { warehouseId: input.warehouseId.toLowerCase(), ids },
      (trx) => this.receiveLines(trx, ids, input, actorId),
      tx,
    );
  }

  private async receiveLines(
    trx: DbTx,
    ids: string[],
    input: LabelQueueReceiveInput,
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

    const candidates = await trx
      .select({ skuId: labelQueueLines.skuId })
      .from(labelQueueLines)
      .where(and(inArray(labelQueueLines.id, ids), eq(labelQueueLines.received, false)));
    if (candidates.length === 0) return { received: 0, lineIds: [] };

    const locked = await trx
      .select({
        id: labelQueueLines.id,
        skuId: labelQueueLines.skuId,
        received: labelQueueLines.received,
        copies: labelQueueLines.copies,
      })
      .from(labelQueueLines)
      .where(
        or(
          and(inArray(labelQueueLines.id, ids), eq(labelQueueLines.received, false)),
          and(
            inArray(
              labelQueueLines.skuId,
              candidates.map((c) => c.skuId),
            ),
            eq(labelQueueLines.received, true),
          ),
        ),
      )
      .orderBy(labelQueueLines.id)
      .for('update');
    const wanted = new Set(ids);
    const pending = locked.filter((line) => !line.received && wanted.has(line.id));
    if (pending.length === 0) return { received: 0, lineIds: [] };

    await this.inbound.simpleInbound(
      {
        warehouseId: input.warehouseId,
        idempotencyKey: `${input.idempotencyKey}:inbound`,
        contractVersion: input.contractVersion,
        items: pending.map((line) => ({
          skuId: line.skuId,
          quantity: line.copies,
          memo: LABEL_QUEUE_RECEIVE_MEMO,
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
            copies: sql`least(${labelQueueLines.copies} + excluded.copies, ${LABEL_MAX_COPIES})`,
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
