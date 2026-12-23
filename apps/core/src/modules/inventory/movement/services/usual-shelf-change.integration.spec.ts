import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { BadRequestError, ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { rememberUsualShelf } from '../../core/services/usual-shelf';
import { inRollbackTx, makeDb } from '../../../fulfillment/services/__support__';
import { ambientDbService } from '../../../fulfillment/services/__support__/simple-outbound-wiring';
import { SkuCatalogManager } from '../../sku-catalog/services/sku-catalog.manager';
import { SkuCatalogReader } from '../../sku-catalog/services/sku-catalog.reader';
import { ChangeUsualShelfDto } from '../dto/usual-shelf.dto';
import { DATABASE_URL, describeIfDb, seed, snapshot, wiringFor } from './__support__/movement-location-policy-fixtures';
import { ShelfHistoryQuery } from './shelf-history.reader';

const ACTOR = '55555555-5555-4555-8555-555555555555';

describeIfDb('정해진 선반 바꾸기와 선반 내역 (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let database: ReturnType<typeof makeDb>;

  beforeAll(() => {
    database = makeDb(DATABASE_URL!);
  });

  afterAll(async () => {
    await database.sql.end();
  });

  async function shelfOf(tx: DbTx, warehouseId: string, extra: Partial<typeof wmsTables.locations.$inferInsert> = {}) {
    const [row] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId, code: `S-${randomUUID().slice(0, 8)}`, locationType: 'zone', ...extra })
      .returning();

    return row;
  }

  async function fixture(tx: DbTx) {
    const f = await seed(tx);
    const [origin] = await tx.select().from(wmsTables.locations).where(eq(wmsTables.locations.id, f.locationId));
    const target = await shelfOf(tx, f.warehouseId);

    return { ...f, origin, target };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const dtoOf = (f: Fixture, extra: Partial<ChangeUsualShelfDto> = {}): ChangeUsualShelfDto => ({
    skuId: f.skuId,
    warehouseId: f.warehouseId,
    toLocationId: f.target.id,
    moves: [],
    contractVersion: 2,
    idempotencyKey: randomUUID(),
    ...extra,
  });

  const change = (tx: DbTx, dto: ChangeUsualShelfDto) => wiringFor(tx).movement.changeUsualShelf(dto, ACTOR);

  const history = (tx: DbTx, f: Fixture, extra: Partial<ShelfHistoryQuery> = {}) =>
    wiringFor(tx).movement.getShelfHistory({ skuId: f.skuId, warehouseId: f.warehouseId, kind: 'all', ...extra }, tx);

  const setPrimary = (tx: DbTx, skuId: string, primaryLocationId: string | null) =>
    tx.update(wmsTables.skus).set({ primaryLocationId }).where(eq(wmsTables.skus.id, skuId));

  async function primaryOf(tx: DbTx, skuId: string) {
    const [row] = await tx
      .select({ id: wmsTables.skus.primaryLocationId })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.id, skuId));

    return row.id;
  }

  it('선반만 바꾸면 재고는 그대로고 내역에 이전·새 선반과 작업자가 남는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      await setPrimary(tx, f.skuId, f.origin.id);
      const before = await snapshot(tx, f);

      expect(await change(tx, dtoOf(f))).toEqual({ changed: true, movedQuantity: 0, toCode: f.target.code });
      expect(await primaryOf(tx, f.skuId)).toBe(f.target.id);
      expect(await snapshot(tx, f)).toEqual(before);
      expect((await history(tx, f)).items).toEqual([
        {
          id: expect.any(String),
          kind: 'usual',
          occurredAt: expect.any(String),
          fromCode: f.origin.code,
          toCode: f.target.code,
          quantity: null,
          actorId: ACTOR,
        },
      ]);
    });
  });

  it('물건과 함께 옮기고, 같은 키로 다시 보내면 한 번만 옮긴다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] });

      const first = await change(tx, dto);
      const state = await snapshot(tx, f);

      expect(first).toEqual({ changed: true, movedQuantity: 5, toCode: f.target.code });
      expect(state.ledgers.find((row) => row.locationId === f.target.id)?.qty).toBe(5);
      expect(await change(tx, dto)).toEqual(first);
      expect(await snapshot(tx, f)).toEqual(state);

      const { items } = await history(tx, f);
      expect(items.map((item) => item.kind).sort()).toEqual(['move', 'usual']);
      expect(items.find((item) => item.kind === 'move')).toMatchObject({ quantity: 5, actorId: ACTOR });
    });
  });

  it('수량이 모자라면 선반도 물건도 그대로다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const before = await snapshot(tx, f);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 6 }] });

      await expect(tx.transaction((savepoint) => change(savepoint, dto))).rejects.toMatchObject({ status: 400 });
      expect(await primaryOf(tx, f.skuId)).toBeNull();
      expect(await snapshot(tx, f)).toEqual(before);
      expect((await history(tx, f)).items).toEqual([]);
    });
  });

  it('다른 창고에 정해져 있으면 함께 보낸 물건도 옮기지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const other = await seed(tx);
      await setPrimary(tx, f.skuId, other.locationId);
      const before = await snapshot(tx, f);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 1 }] });

      await expect(tx.transaction((savepoint) => change(savepoint, dto))).rejects.toThrow(
        '다른 창고에 정해진 선반이 있어요',
      );
      expect(await primaryOf(tx, f.skuId)).toBe(other.locationId);
      expect(await snapshot(tx, f)).toEqual(before);
    });
  });

  it('다른 창고·중지·시스템 도착 선반과 시스템 자리에서 옮기기는 400', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const other = await seed(tx);
      await f.wiring.location.ensureSystemLocations(f.warehouseId, tx);
      const zone = await f.wiring.location.getSystemLocationByRole(f.warehouseId, 'inbound_default', tx);
      const refused = [
        dtoOf(f, { toLocationId: other.locationId }),
        dtoOf(f, { toLocationId: f.dest.id }),
        dtoOf(f, { toLocationId: zone.id }),
        dtoOf(f, { moves: [{ fromLocationId: zone.id, quantity: 1 }] }),
      ];

      for (const dto of refused) {
        await expect(tx.transaction((savepoint) => change(savepoint, dto))).rejects.toBeInstanceOf(BadRequestError);
      }
      expect(await primaryOf(tx, f.skuId)).toBeNull();
    });
  });

  it('이미 그 선반이면 물건만 옮기고, 옮길 것도 없으면 409', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      await setPrimary(tx, f.skuId, f.target.id);

      await expect(tx.transaction((savepoint) => change(savepoint, dtoOf(f)))).rejects.toBeInstanceOf(ConflictError);
      expect(await change(tx, dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 2 }] }))).toMatchObject({
        changed: false,
        movedQuantity: 2,
      });
      expect((await history(tx, f)).items.map((item) => item.kind)).toEqual(['move']);
    });
  });

  it('가져온 상품위치만 있던 상품은 그 번호가 이전 선반이고, 가져온 글자는 그대로 둔다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: f.skuId, positionCode: '옛 창고' });

      await change(tx, dtoOf(f));

      expect((await history(tx, f)).items).toEqual([expect.objectContaining({ fromCode: '옛 창고' })]);
      const [position] = await tx
        .select()
        .from(wmsTables.skuShelfPositions)
        .where(eq(wmsTables.skuShelfPositions.skuId, f.skuId));
      expect(position.positionCode).toBe('옛 창고');
    });
  });

  it('처음 기억한 선반과 상품 수정으로 바꾼 선반도 남는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const dbService = ambientDbService(tx);
      const catalog = new SkuCatalogManager(dbService, new SkuCatalogReader(dbService), {
        recalculateAndPublishForSku: jest.fn(),
      } as never);

      await rememberUsualShelf(tx, f.skuId, f.origin.id, f.warehouseId, undefined);
      await catalog.update(f.skuId, { primaryLocationId: f.target.id }, tx, ACTOR);
      await catalog.update(f.skuId, { primaryLocationId: f.target.id }, tx, ACTOR);

      expect((await history(tx, f)).items.map(({ fromCode, toCode, actorId }) => [fromCode, toCode, actorId])).toEqual([
        [f.origin.code, f.target.code, ACTOR],
        [null, f.origin.code, null],
      ]);
    });
  });

  it('적치와 적치 취소는 입고존과 선반 사이의 이동 둘로 보인다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const { kernel } = f.wiring;
      const { lines } = await kernel.recordArrival(
        {
          source: 'direct',
          method: 'simple',
          warehouseId: f.warehouseId,
          reason: 'shelf-history',
          lines: [{ skuId: f.skuId, quantity: 3, eventKey: randomUUID() }],
        },
        tx,
      );
      const { workLogId } = await kernel.putaway(
        { receiptLineId: lines[0].id, toLocationId: f.target.id, quantity: 3, eventKey: randomUUID() },
        tx,
      );
      await kernel.cancelPutaway({ workLogId, actorId: ACTOR }, tx);

      const { items } = await history(tx, f, { kind: 'move' });

      expect(items.map(({ fromCode, toCode, quantity }) => [fromCode, toCode, quantity])).toEqual([
        [f.target.code, '입고존', 3],
        ['입고존', f.target.code, 3],
      ]);
    });
  });

  it('시각이 같거나 마이크로초만 다른 줄이 많아도 쪽을 넘기며 빠지거나 겹치지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const times = Array.from({ length: 120 }, (_, i) => `2026-12-22T01:00:00.123${String(i % 7).padStart(3, '0')}Z`);

      for (const [i, at] of times.entries()) {
        if (i % 2 === 0) {
          const [row] = await tx
            .insert(wmsTables.skuShelfChanges)
            .values({ skuId: f.skuId, warehouseId: f.warehouseId, toCode: `U-${i}` })
            .returning({ id: wmsTables.skuShelfChanges.id });
          await tx.execute(
            sql`UPDATE sku_shelf_changes SET occurred_at = ${at}::timestamptz WHERE id = ${row.id}::uuid`,
          );
        } else {
          const [row] = await tx
            .insert(wmsTables.stockEvents)
            .values({
              skuId: f.skuId,
              fromWarehouseId: f.warehouseId,
              toWarehouseId: f.warehouseId,
              fromLocationId: f.origin.id,
              toLocationId: f.target.id,
              fromState: 'ON_HAND',
              toState: 'ON_HAND',
              transitionType: 'MOVE',
              quantity: 1,
              occurredAt: new Date(at),
            })
            .returning({ id: wmsTables.stockEvents.id });
          await tx.execute(sql`UPDATE stock_events SET occurred_at = ${at}::timestamptz WHERE id = ${row.id}::uuid`);
        }
      }

      const seen: string[] = [];
      let cursor: string | undefined;

      do {
        const page = await history(tx, f, { cursor });
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && seen.length < 500);

      expect(seen).toHaveLength(120);
      expect(new Set(seen).size).toBe(120);
    });
  });
});

describeIfDb('같은 상품의 선반을 동시에 바꾸기 (두 PostgreSQL 연결)', () => {
  jest.setTimeout(120_000);

  let first: ReturnType<typeof makeDb>;
  let second: ReturnType<typeof makeDb>;

  beforeAll(() => {
    first = makeDb(DATABASE_URL!);
    second = makeDb(DATABASE_URL!);
  });

  afterAll(async () => {
    await first.sql.end();
    await second.sql.end();
  });

  it('뒤에 바꾼 기록의 이전 선반은 앞에서 바꾼 선반이고, 시각도 뒤다', async () => {
    const { skuId, warehouseId, holderId, shelves } = await first.db.transaction(async (tx) => {
      const suffix = randomUUID();
      const [warehouse] = await tx
        .insert(wmsTables.warehouses)
        .values({ name: `shelf-race-${suffix}` })
        .returning();
      const [holder] = await tx
        .insert(wmsTables.holders)
        .values({ name: `shelf-race-${suffix}` })
        .returning();
      const [sku] = await tx
        .insert(wmsTables.skus)
        .values({ name: '동시 변경', code: `RACE-${suffix}`, holderId: holder.id })
        .returning();
      const rows = await tx
        .insert(wmsTables.locations)
        .values(['A', 'B'].map((code) => ({ warehouseId: warehouse.id, code, locationType: 'zone' as const })))
        .returning();

      return { skuId: sku.id, warehouseId: warehouse.id, holderId: holder.id, shelves: rows };
    });
    const dtoOf = (toLocationId: string): ChangeUsualShelfDto => ({
      skuId,
      warehouseId,
      toLocationId,
      moves: [],
      contractVersion: 2,
      idempotencyKey: randomUUID(),
    });
    const dtos = shelves.map((shelf) => dtoOf(shelf.id));
    let later: Promise<unknown> | undefined;

    try {
      const [peer] = await second.sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;

      await first.db.transaction(async (tx) => {
        await wiringFor(tx).movement.changeUsualShelf(dtos[0], ACTOR);
        later = second.db.transaction((other) => wiringFor(other).movement.changeUsualShelf(dtos[1], ACTOR));
        later.catch(() => undefined);

        for (let attempt = 0; ; attempt += 1) {
          const [row] = await tx.execute<{ blocked: boolean }>(
            sql`SELECT cardinality(pg_blocking_pids(${peer.pid})) > 0 AS blocked`,
          );
          if (row.blocked) break;
          if (attempt > 400) throw new Error('second change did not wait for the first');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      });
      await later;

      const { items } = await first.db.transaction((tx) =>
        wiringFor(tx).movement.getShelfHistory({ skuId, warehouseId, kind: 'usual' }, tx),
      );
      expect(items.map(({ fromCode, toCode }) => [fromCode, toCode])).toEqual([
        ['A', 'B'],
        [null, 'A'],
      ]);
    } finally {
      await later?.catch(() => undefined);
      await first.db.transaction(async (tx) => {
        for (const dto of dtos) {
          await tx
            .delete(wmsTables.inventoryIdempotencyRequests)
            .where(eq(wmsTables.inventoryIdempotencyRequests.key, dto.idempotencyKey));
        }
        await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.id, skuId));
        await tx.delete(wmsTables.locations).where(eq(wmsTables.locations.warehouseId, warehouseId));
        await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holderId));
        await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, warehouseId));
      });
    }
  });
});
