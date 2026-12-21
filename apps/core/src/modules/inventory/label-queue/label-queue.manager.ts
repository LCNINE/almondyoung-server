import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { LABEL_MAX_COPIES } from '@packages/domain-types';
import { wmsTables, wmsSchema, DbTx } from '../schema/inventory.schema';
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

@Injectable()
export class LabelQueueManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: LabelQueueReader,
  ) {}

  async add(items: LabelQueueAddItem[], tx?: DbTx): Promise<{ added: number }> {
    const merged = new Map<string, LabelQueueAddItem>();
    for (const item of items) {
      const skuId = item.skuId.toLowerCase();
      const key = `${skuId}:${item.received}`;
      const copies = (merged.get(key)?.copies ?? 0) + item.copies;
      merged.set(key, { skuId, received: item.received, copies: Math.min(copies, LABEL_MAX_COPIES) });
    }
    const values = [...merged.values()];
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

    return this.dbService.run(async (trx) => {
      let consumed = 0;
      let removed = 0;
      for (const [id, copies] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
        const [line] = await trx
          .select({ copies: labelQueueLines.copies })
          .from(labelQueueLines)
          .where(eq(labelQueueLines.id, id))
          .for('update');
        if (!line) continue;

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
}
