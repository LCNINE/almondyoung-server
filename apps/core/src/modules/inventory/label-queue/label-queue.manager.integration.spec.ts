import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbService } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { LABEL_MAX_COPIES } from '@packages/domain-types';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { inRollbackTx, seedHolder } from '../../fulfillment/services/__support__';
import { labelQueueLines } from './label-queue.schema';
import { LabelQueueManager } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';
import { makeInboundService } from '../inbound/services/__fixtures__/inbound-harness';
import { InventoryIdempotencyService } from '../core/services/inventory-idempotency.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('LabelQueueManager (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);

  let dbService: DbService<typeof wmsSchema>;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let observer: postgres.Sql;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    db = dbService.db;
    observer = postgres(DATABASE_URL ?? '', { max: 1 });
  });

  afterAll(async () => {
    await observer.end();
    await dbService.onApplicationShutdown();
  });

  function wire() {
    const reader = new LabelQueueReader(dbService);
    return {
      reader,
      manager: new LabelQueueManager(
        dbService,
        reader,
        makeInboundService(db),
        new InventoryIdempotencyService(dbService),
      ),
    };
  }

  async function seedSku(trx: DbTx, input: { name?: string; groupName?: string; supplierName?: string } = {}) {
    const { holderId } = await seedHolder(trx);
    const tag = randomUUID();
    let groupId: string | undefined;
    if (input.groupName) {
      const [group] = await trx
        .insert(wmsTables.skuGroups)
        .values({ name: input.groupName, code: `LQ-G-${tag}` })
        .returning();
      groupId = group.id;
    }
    const [sku] = await trx
      .insert(wmsTables.skus)
      .values({ name: input.name ?? 'lq-option', code: `LQ-${tag}`, holderId, groupId })
      .returning();
    if (input.supplierName) {
      const [supplier] = await trx.insert(wmsTables.suppliers).values({ name: input.supplierName }).returning();
      await trx.insert(wmsTables.skuSuppliers).values({ skuId: sku.id, supplierId: supplier.id });
    }
    return sku.id;
  }

  async function linesOf(trx: DbTx, skuId: string) {
    return trx.select().from(labelQueueLines).where(eq(labelQueueLines.skuId, skuId));
  }

  describe('add', () => {
    it('같은 sku 와 입고 여부로 두 번 쌓으면 한 줄로 더하고 처음 시각을 지킨다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const skuId = await seedSku(trx);

        await manager.add([{ skuId, copies: 2, received: true }], trx);
        const [first] = await linesOf(trx, skuId);
        await trx
          .update(labelQueueLines)
          .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
          .where(eq(labelQueueLines.id, first.id));
        await manager.add([{ skuId, copies: 3, received: true }], trx);

        const lines = await linesOf(trx, skuId);
        expect(lines).toHaveLength(1);
        expect(lines[0].copies).toBe(5);
        expect(lines[0].createdAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
      });
    });

    it('입고 true 와 false 는 두 줄이다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const skuId = await seedSku(trx);

        const result = await manager.add(
          [
            { skuId, copies: 1, received: true },
            { skuId, copies: 1, received: false },
          ],
          trx,
        );

        expect(result.added).toBe(2);
        expect(await linesOf(trx, skuId)).toHaveLength(2);
      });
    });

    it.each([
      [true, LABEL_MAX_COPIES + 12],
      [false, LABEL_MAX_COPIES],
    ])('합이 상한을 넘으면 입고됨 줄은 모두 남기고 미입고 줄은 상한으로 자른다 (입고 %p)', async (received, copies) => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const skuId = await seedSku(trx);

        await manager.add(
          [
            { skuId, copies: LABEL_MAX_COPIES, received },
            { skuId, copies: 5, received },
          ],
          trx,
        );
        await manager.add([{ skuId, copies: 7, received }], trx);

        const [line] = await linesOf(trx, skuId);
        expect(line.copies).toBe(copies);
      });
    });

    it('대문자 skuId 도 같은 SKU 로 받는다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const skuId = await seedSku(trx);

        await manager.add(
          [
            { skuId: skuId.toUpperCase(), copies: 2, received: true },
            { skuId, copies: 1, received: true },
          ],
          trx,
        );

        const lines = await linesOf(trx, skuId);
        expect(lines).toHaveLength(1);
        expect(lines[0].copies).toBe(3);
      });
    });

    it('없는 skuId 는 BadRequestError 다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();

        await expect(manager.add([{ skuId: randomUUID(), copies: 1, received: true }], trx)).rejects.toBeInstanceOf(
          BadRequestError,
        );
      });
    });
  });

  describe('consume', () => {
    async function lineWith(trx: DbTx, copies: number) {
      const { manager } = wire();
      const skuId = await seedSku(trx);
      await manager.add([{ skuId, copies, received: true }], trx);
      const [line] = await linesOf(trx, skuId);
      return { skuId, lineId: line.id };
    }

    it('매수 5 줄에 3 을 빼면 2 가 남는다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const { skuId, lineId } = await lineWith(trx, 5);

        expect(await manager.consume([{ id: lineId, copies: 3 }], trx)).toEqual({ consumed: 1, removed: 0 });
        const [line] = await linesOf(trx, skuId);
        expect(line.copies).toBe(2);
      });
    });

    it('3 을 본 뒤 5 가 더해진 줄에 3 을 빼면 더해진 매수가 남는다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const { skuId, lineId } = await lineWith(trx, 3);
        await manager.add([{ skuId, copies: 5, received: true }], trx);

        await manager.consume([{ id: lineId, copies: 3 }], trx);

        const [line] = await linesOf(trx, skuId);
        expect(line.copies).toBe(5);
      });
    });

    it('매수 3 줄에 3 을 빼면 줄이 지워진다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const { skuId, lineId } = await lineWith(trx, 3);

        expect(await manager.consume([{ id: lineId, copies: 3 }], trx)).toEqual({ consumed: 1, removed: 1 });
        expect(await linesOf(trx, skuId)).toHaveLength(0);
      });
    });

    it('같은 요청을 두 번 보내도 두 번째는 에러 없이 건너뛴다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const { skuId, lineId } = await lineWith(trx, 3);

        await manager.consume([{ id: lineId, copies: 3 }], trx);
        expect(await manager.consume([{ id: lineId, copies: 3 }], trx)).toEqual({ consumed: 0, removed: 0 });
        expect(await linesOf(trx, skuId)).toHaveLength(0);
      });
    });

    it('없는 id 는 건너뛴다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();

        expect(await manager.consume([{ id: randomUUID(), copies: 1 }], trx)).toEqual({ consumed: 0, removed: 0 });
      });
    });
  });

  describe('consume 동시 요청 (커밋, 직접 정리)', () => {
    async function waitForLockWaiter() {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [row] = await observer<{ n: number }[]>`
          select count(*)::int as n from pg_stat_activity
          where wait_event_type = 'Lock' and state = 'active' and query ilike '%label_queue_lines%'`;
        if (row.n > 0) return;

        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('두 번째 consume 이 잠금을 기다리지 않았다');
    }

    it('같은 줄을 두 요청이 동시에 빼면 둘 다 빠지고 줄이 지워진다', async () => {
      const { manager } = wire();
      const { holderId, skuId } = await db.transaction(async (trx) => {
        const id = await seedSku(trx);
        await manager.add([{ skuId: id, copies: 5, received: true }], trx);
        const [sku] = await trx
          .select({ holderId: wmsTables.skus.holderId })
          .from(wmsTables.skus)
          .where(eq(wmsTables.skus.id, id));

        return { holderId: sku.holderId, skuId: id };
      });

      try {
        const [line] = await db.select().from(labelQueueLines).where(eq(labelQueueLines.skuId, skuId));
        let second: Promise<{ consumed: number; removed: number }> | undefined;
        const first = await db.transaction(async (trx) => {
          const result = await manager.consume([{ id: line.id, copies: 3 }], trx);
          second = manager.consume([{ id: line.id, copies: 3 }]);
          await waitForLockWaiter();

          return result;
        });

        expect(first).toEqual({ consumed: 1, removed: 0 });
        expect(await second).toEqual({ consumed: 1, removed: 1 });
        expect(await db.select().from(labelQueueLines).where(eq(labelQueueLines.skuId, skuId))).toHaveLength(0);
      } finally {
        await db.delete(labelQueueLines).where(eq(labelQueueLines.skuId, skuId));
        await db.delete(wmsTables.skus).where(eq(wmsTables.skus.id, skuId));
        await db.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holderId));
      }
    });
  });

  describe('setCopies', () => {
    it('매수를 바꾸고 줄을 돌려준다, 없는 id 는 NotFound', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const skuId = await seedSku(trx);
        await manager.add([{ skuId, copies: 2, received: false }], trx);
        const [line] = await linesOf(trx, skuId);

        const updated = await manager.setCopies(line.id, 9, trx);

        expect(updated.copies).toBe(9);
        expect(updated.received).toBe(false);
        await expect(manager.setCopies(randomUUID(), 1, trx)).rejects.toBeInstanceOf(NotFoundError);
      });
    });
  });

  describe('remove', () => {
    it('ids 로 고른 줄만 지운다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const a = await seedSku(trx);
        const b = await seedSku(trx);
        await manager.add(
          [
            { skuId: a, copies: 1, received: true },
            { skuId: b, copies: 1, received: true },
          ],
          trx,
        );
        const [lineA] = await linesOf(trx, a);

        expect(await manager.remove({ ids: [lineA.id, randomUUID()] }, trx)).toEqual({ deleted: 1 });
        expect(await linesOf(trx, a)).toHaveLength(0);
        expect(await linesOf(trx, b)).toHaveLength(1);
      });
    });

    it('all 이면 전부 지운다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager } = wire();
        const a = await seedSku(trx);
        await manager.add(
          [
            { skuId: a, copies: 1, received: true },
            { skuId: a, copies: 1, received: false },
          ],
          trx,
        );
        const before = await trx.select().from(labelQueueLines);

        expect(await manager.remove({ all: true }, trx)).toEqual({ deleted: before.length });
        expect(await trx.select().from(labelQueueLines)).toHaveLength(0);
      });
    });
  });

  describe('list', () => {
    it('상품명순, 공급처명순(없으면 끝), 지운 SKU 표시', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager, reader } = wire();
        const tag = randomUUID().slice(0, 8);
        const grouped = await seedSku(trx, {
          name: 'opt-1',
          groupName: `${tag}-b-group`,
          supplierName: `${tag}-z-sup`,
        });
        const ungrouped = await seedSku(trx, { name: `${tag}-a-sku`, supplierName: `${tag}-a-sup` });
        const noSupplier = await seedSku(trx, { name: `${tag}-c-sku` });
        await manager.add(
          [
            { skuId: noSupplier, copies: 1, received: true },
            { skuId: grouped, copies: 2, received: false },
            { skuId: ungrouped, copies: 3, received: true },
          ],
          trx,
        );
        await trx.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, noSupplier));
        const ours = new Set([grouped, ungrouped, noSupplier]);
        const pick = (lines: { skuId: string }[]) => lines.filter((l) => ours.has(l.skuId)).map((l) => l.skuId);

        const byName = await reader.list('name', trx);
        expect(pick(byName)).toEqual([ungrouped, grouped, noSupplier]);

        const bySupplier = await reader.list('supplier', trx);
        expect(pick(bySupplier)).toEqual([ungrouped, grouped, noSupplier]);
        const supplierOrder = bySupplier.filter((l) => ours.has(l.skuId)).map((l) => l.supplierName);
        expect(supplierOrder).toEqual([`${tag}-a-sup`, `${tag}-z-sup`, null]);

        const groupedLine = byName.find((l) => l.skuId === grouped);
        expect(groupedLine).toMatchObject({
          productName: `${tag}-b-group`,
          optionName: 'opt-1',
          copies: 2,
          received: false,
          deleted: false,
          barcode: null,
        });
        expect(byName.find((l) => l.skuId === ungrouped)?.productName).toBe(`${tag}-a-sku`);
        expect(byName.find((l) => l.skuId === noSupplier)?.deleted).toBe(true);
        expect(typeof byName[0].createdAt).toBe('string');
      });
    });

    it('대표 바코드를 싣는다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { manager, reader } = wire();
        const skuId = await seedSku(trx);
        const tag = randomUUID().slice(0, 8);
        await trx.insert(wmsTables.skuBarcodes).values([
          { skuId, barcode: `A-${tag}`, isPrimary: false },
          { skuId, barcode: `P-${tag}`, isPrimary: true },
        ]);
        await manager.add([{ skuId, copies: 1, received: true }], trx);

        const lines = await reader.list('created', trx);
        expect(lines.find((l) => l.skuId === skuId)?.barcode).toBe(`P-${tag}`);
      });
    });
  });
});
