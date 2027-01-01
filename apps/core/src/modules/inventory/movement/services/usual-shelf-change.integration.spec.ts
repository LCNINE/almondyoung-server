import { randomUUID } from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { BadRequestError, ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { rememberUsualShelf } from '../../core/services/usual-shelf';
import {
  confirmedReserved,
  inRollbackTx,
  makeDb,
  receiveStock,
  seedPickableShipment,
} from '../../../fulfillment/services/__support__';
import { ambientDbService } from '../../../fulfillment/services/__support__/simple-outbound-wiring';
import { SkuCatalogManager } from '../../sku-catalog/services/sku-catalog.manager';
import { SkuCatalogReader } from '../../sku-catalog/services/sku-catalog.reader';
import {
  PUTAWAY_EVENT_CANCEL_MESSAGE,
  StockProjectionManager,
} from '../../stock-projection/services/stock-projection.manager';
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

  const change = (tx: DbTx, dto: ChangeUsualShelfDto, actorId = ACTOR) =>
    wiringFor(tx).movement.changeUsualShelf(dto, actorId);

  const anyText: unknown = expect.any(String);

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
          id: anyText,
          kind: 'usual',
          occurredAt: anyText,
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

  it('두 번째 선반에서 모자라면 첫 번째 선반의 이동, 저널, 작업, 멱등 기록까지 되돌린다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const second = await shelfOf(tx, f.warehouseId);
      const actorId = randomUUID();
      const before = await snapshot(tx, f);
      const dto = dtoOf(f, {
        moves: [
          { fromLocationId: f.locationId, quantity: 5 },
          { fromLocationId: second.id, quantity: 1 },
        ],
      });

      await expect(change(tx, dto, actorId)).rejects.toMatchObject({ status: 400 });

      expect(await primaryOf(tx, f.skuId)).toBeNull();
      expect(await snapshot(tx, f)).toEqual(before);
      expect(
        await tx.select().from(wmsTables.stockJournals).where(eq(wmsTables.stockJournals.actorId, actorId)),
      ).toEqual([]);
      expect(
        await tx.select().from(wmsTables.movementJobLines).where(eq(wmsTables.movementJobLines.skuId, f.skuId)),
      ).toEqual([]);
      expect(
        await tx
          .select()
          .from(wmsTables.inventoryIdempotencyRequests)
          .where(eq(wmsTables.inventoryIdempotencyRequests.key, dto.idempotencyKey)),
      ).toEqual([]);
    });
  });

  it('보낸 것보다 재고가 많거나 빠진 선반이 있으면 409 이고, 시스템 자리와 새 선반의 재고는 세지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const second = await shelfOf(tx, f.warehouseId);
      await f.wiring.location.ensureSystemLocations(f.warehouseId, tx);
      const zone = await f.wiring.location.getSystemLocationByRole(f.warehouseId, 'inbound_default', tx);

      for (const locationId of [second.id, zone.id, f.target.id]) {
        await receiveStock(f.wiring.command, tx, { ...f, locationId, quantity: 2 });
      }

      const before = await snapshot(tx, f);
      const all = [
        { fromLocationId: f.locationId, quantity: 5 },
        { fromLocationId: second.id, quantity: 2 },
      ];

      for (const moves of [[all[0]], [all[0], { ...all[1], quantity: 1 }]]) {
        await expect(tx.transaction((savepoint) => change(savepoint, dtoOf(f, { moves })))).rejects.toThrow(
          '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요',
        );
      }
      expect(await snapshot(tx, f)).toEqual(before);
      expect(await primaryOf(tx, f.skuId)).toBeNull();
      expect(await change(tx, dtoOf(f, { moves: all }))).toMatchObject({ changed: true, movedQuantity: 7 });
    });
  });

  it('거절한 요청은 재고가 채워진 뒤 같은 키로 와도 옮기지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 6 }] });

      await expect(change(tx, dto)).rejects.toMatchObject({ status: 400 });
      await receiveStock(f.wiring.command, tx, { ...f, quantity: 1 });
      const restocked = await snapshot(tx, f);

      await expect(change(tx, dto)).rejects.toThrow('이미 거절된 요청이에요. 필요하면 새로 해 주세요.');
      expect(await snapshot(tx, f)).toEqual(restocked);
      expect(await primaryOf(tx, f.skuId)).toBeNull();

      expect(await change(tx, { ...dto, idempotencyKey: randomUUID() })).toMatchObject({ movedQuantity: 6 });
    });
  });

  it('같은 키에 수량, 도착 선반, 작업자가 다르면 409 이고 아무것도 바뀌지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const elsewhere = await shelfOf(tx, f.warehouseId);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] });
      await change(tx, dto);
      const state = await snapshot(tx, f);
      const others: [ChangeUsualShelfDto, string][] = [
        [{ ...dto, moves: [{ fromLocationId: f.locationId, quantity: 4 }] }, ACTOR],
        [{ ...dto, toLocationId: elsewhere.id }, ACTOR],
        [dto, randomUUID()],
      ];

      for (const [other, actorId] of others) {
        await expect(change(tx, other, actorId)).rejects.toMatchObject({ code: 'OPERATION_PAYLOAD_MISMATCH' });
      }
      expect(await snapshot(tx, f)).toEqual(state);
      expect(await primaryOf(tx, f.skuId)).toBe(f.target.id);
    });
  });

  it('uuid 가 아닌 작업자도 물건을 옮길 수 있고 작업자는 비워 둔다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);

      await change(tx, dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] }), 'service-account');

      expect((await history(tx, f)).items.map((item) => item.actorId)).toEqual([null, null]);
    });
  });

  it('지워진 상품은 거절하되, 지우기 전에 성공한 요청은 저장된 응답을 돌려준다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const dto = dtoOf(f);
      const first = await change(tx, dto);
      await tx.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, f.skuId));

      expect(await change(tx, dto)).toEqual(first);
      await expect(change(tx, dtoOf(f, { toLocationId: f.origin.id }))).rejects.toThrow('상품을 찾을 수 없어요');
      expect(await primaryOf(tx, f.skuId)).toBe(f.target.id);
    });
  });

  it('출고 작업이 잡은 재고는 옮기지 않고 선반도 그대로 둔다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const [batch] = await tx
        .insert(wmsTables.outboundBatches)
        .values({ batchNumber: `SHELF-${randomUUID()}`, warehouseId: f.warehouseId, pickingMethod: 'individual' })
        .returning();
      const [session] = await tx
        .insert(wmsTables.batchInventorySessions)
        .values({ batchId: batch.id, status: 'active', handedInQty: 4 })
        .returning();
      await tx.insert(wmsTables.batchInventorySessionBalances).values({
        sessionId: session.id,
        skuId: f.skuId,
        sourceLocationId: f.locationId,
        custodyType: 'AT_SOURCE',
        qty: 4,
      });
      const before = await snapshot(tx, f);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] });

      await expect(change(tx, dto)).rejects.toMatchObject({
        status: 409,
        response: { code: 'BATCH_CONTROLLED_STOCK' },
      });
      expect(await snapshot(tx, f)).toEqual(before);
      expect(await primaryOf(tx, f.skuId)).toBeNull();
    });
  });

  it('일반 예약이 잡힌 재고는 같은 창고 안에서 옮길 수 있고 예약은 그대로다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const picked = await seedPickableShipment(tx, 2);
      const target = await shelfOf(tx, picked.warehouseId);

      const result = await change(tx, {
        skuId: picked.skuId,
        warehouseId: picked.warehouseId,
        toLocationId: target.id,
        moves: [{ fromLocationId: picked.locationId, quantity: 2 }],
        contractVersion: 2,
        idempotencyKey: randomUUID(),
      });

      expect(result).toMatchObject({ changed: true, movedQuantity: 2 });
      expect(await confirmedReserved(tx, picked.skuId, picked.warehouseId)).toBe(2);
      expect((await snapshot(tx, picked)).ledgers.find((row) => row.locationId === target.id)?.qty).toBe(2);
    });
  });

  it('옛 이동의 본문 작업자와 되돌린 이동의 원래 작업자는 보이지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const { movement, eventStore } = wiringFor(tx);
      const lines = [{ skuId: f.skuId, fromLocationId: f.locationId, toLocationId: f.target.id, quantity: 1 }];
      // v1 의 키는 글자가 자유로워 새 계약의 키처럼 보일 수 있다.
      await movement.moveImmediately({
        warehouseId: f.warehouseId,
        idempotencyKey: `x.v2:${randomUUID()}`,
        actorId: ACTOR,
        lines,
      });
      const { lines: moved } = await movement.moveImmediately(
        { warehouseId: f.warehouseId, contractVersion: 2, idempotencyKey: randomUUID(), lines },
        ACTOR,
      );
      const eventId = moved[0].eventId;
      if (!eventId) throw new Error('movement event missing');
      const reversal = await eventStore.reverseEvent(eventId, 'test', tx);

      const { items } = await history(tx, f, { kind: 'move' });
      const actors = new Map(items.map((item) => [item.id, item.actorId]));

      expect(items).toHaveLength(3);
      expect(actors.get(eventId)).toBe(ACTOR);
      expect(actors.get(reversal.id)).toBeNull();
      expect([...actors.values()].filter((actorId) => actorId === null)).toHaveLength(2);
    });
  });

  it('시스템 자리는 등록된 이름으로 보인다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const named = await shelfOf(tx, f.warehouseId, {
        isSystem: true,
        systemRole: 'return_default',
        displayName: '반품 기본존',
      });
      await wiringFor(tx).movement.moveImmediately({
        warehouseId: f.warehouseId,
        idempotencyKey: randomUUID(),
        lines: [{ skuId: f.skuId, fromLocationId: f.locationId, toLocationId: named.id, quantity: 1 }],
      });

      expect((await history(tx, f)).items).toEqual([
        expect.objectContaining({ fromCode: f.origin.code, toCode: '반품 기본존' }),
      ]);
    });
  });

  it('다른 창고에 정해져 있으면 함께 보낸 물건도 옮기지 않는다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const other = await seed(tx);
      await setPrimary(tx, f.skuId, other.locationId);
      const before = await snapshot(tx, f);
      const dto = dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] });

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
      expect(await change(tx, dtoOf(f, { moves: [{ fromLocationId: f.locationId, quantity: 5 }] }))).toMatchObject({
        changed: false,
        movedQuantity: 5,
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

  it('일반 이동은 가져온 상품위치가 등록된 선반이면 기억하지 않고, 등록되지 않은 글자면 기억한다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const registered = await shelfOf(tx, f.warehouseId, { code: 'A-01-02' });
      const move = () =>
        wiringFor(tx).movement.moveImmediately({
          warehouseId: f.warehouseId,
          idempotencyKey: randomUUID(),
          lines: [
            {
              skuId: f.skuId,
              fromLocationId: f.locationId,
              toLocationId: f.target.id,
              quantity: 1,
              rememberAsUsual: true,
            },
          ],
        });
      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: f.skuId, positionCode: registered.code });

      expect((await move()).usualShelfSkuIds).toEqual([]);
      expect(await primaryOf(tx, f.skuId)).toBeNull();

      await tx
        .update(wmsTables.skuShelfPositions)
        .set({ positionCode: '옛 창고' })
        .where(eq(wmsTables.skuShelfPositions.skuId, f.skuId));

      expect((await move()).usualShelfSkuIds).toEqual([f.skuId]);
      expect(await primaryOf(tx, f.skuId)).toBe(f.target.id);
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

  it('적치와 적치 취소는 입고존과 선반 사이의 이동 둘로 보이고, 일반 취소로는 되돌리지 못한다', async () => {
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
      const projection = new StockProjectionManager(ambientDbService(tx), f.wiring.eventStore, f.wiring.command);
      const refuseGeneralCancel = async () => {
        const [log] = await tx
          .select()
          .from(wmsTables.inboundWorkLogs)
          .where(eq(wmsTables.inboundWorkLogs.id, workLogId));

        for (const eventId of [log.eventId, log.cancelEventId]) {
          if (eventId) {
            await expect(projection.cancelEvent(eventId, { reason: 'test' }, undefined, tx)).rejects.toThrow(
              PUTAWAY_EVENT_CANCEL_MESSAGE,
            );
          }
        }
      };

      await refuseGeneralCancel();
      await kernel.cancelPutaway({ workLogId, actorId: ACTOR }, tx);
      await refuseGeneralCancel();

      const { items } = await history(tx, f, { kind: 'move' });

      expect(items.map(({ fromCode, toCode, quantity, actorId }) => [fromCode, toCode, quantity, actorId])).toEqual([
        [f.target.code, '입고존', 3, ACTOR],
        ['입고존', f.target.code, 3, null],
      ]);
    });
  });

  it('시각이 같거나 마이크로초만 다르고 id 까지 같은 줄이 있어도 정확한 순서로 한 번씩만 나온다', async () => {
    await inRollbackTx(database.db, async (tx) => {
      const f = await fixture(tx);
      const times = Array.from(
        { length: 120 },
        (_, i) => `2026-12-22T01:00:00.123${String((i >> 1) % 7).padStart(3, '0')}Z`,
      );
      const stored: { at: string; id: string; kind: string }[] = [];

      for (const [i, at] of times.entries()) {
        if (i % 2 === 0) {
          const [row] = await tx
            .insert(wmsTables.skuShelfChanges)
            .values({ skuId: f.skuId, warehouseId: f.warehouseId, toCode: `U-${i}` })
            .returning({ id: wmsTables.skuShelfChanges.id });
          await tx.execute(
            sql`UPDATE sku_shelf_changes SET occurred_at = ${at}::timestamptz WHERE id = ${row.id}::uuid`,
          );
          stored.push({ at, id: row.id, kind: 'usual' });
        } else {
          const [row] = await tx
            .insert(wmsTables.stockEvents)
            .values({
              id: i % 4 === 1 ? stored[i - 1].id : randomUUID(),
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
          stored.push({ at, id: row.id, kind: 'move' });
        }
      }

      const seen: string[] = [];
      let cursor: string | undefined;

      do {
        const page = await history(tx, f, { cursor });
        seen.push(...page.items.map((item) => `${item.id} ${item.kind}`));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && seen.length < 500);

      const expected = stored
        .map(({ at, id, kind }) => `${at} ${id} ${kind}`)
        .sort()
        .reverse()
        .map((row) => row.slice(row.indexOf(' ') + 1));
      expect(seen).toEqual(expected);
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

  async function waitUntilBlocked(tx: DbTx, pid: number) {
    for (let attempt = 0; attempt <= 400; attempt += 1) {
      const [row] = await tx.execute<{ blocked: boolean }>(
        sql`SELECT cardinality(pg_blocking_pids(${pid})) > 0 AS blocked`,
      );

      if (row.blocked) return;

      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    throw new Error('second change did not wait for the first');
  }

  it('같은 요청이 동시에 두 번 와도 한 번만 옮기고 같은 응답을 준다', async () => {
    const f = await first.db.transaction(async (tx) => {
      const seeded = await seed(tx);
      const [target] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: seeded.warehouseId, code: `S-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
        .returning();

      return { ...seeded, target };
    });
    const dto: ChangeUsualShelfDto = {
      skuId: f.skuId,
      warehouseId: f.warehouseId,
      toLocationId: f.target.id,
      moves: [{ fromLocationId: f.locationId, quantity: 5 }],
      contractVersion: 2,
      idempotencyKey: randomUUID(),
    };
    let later: Promise<unknown> | undefined;

    try {
      const [peer] = await second.sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const response = await first.db.transaction(async (tx) => {
        const result = await wiringFor(tx).movement.changeUsualShelf(dto, ACTOR);
        later = second.db.transaction((other) => wiringFor(other).movement.changeUsualShelf(dto, ACTOR));
        later.catch(() => undefined);
        await waitUntilBlocked(tx, peer.pid);

        return result;
      });

      expect(await later).toEqual(response);

      const state = await first.db.transaction((tx) => snapshot(tx, f));
      expect(state.ledgers.find((row) => row.locationId === f.target.id)?.qty).toBe(5);
      expect(state.events.filter((event) => event.transitionType === 'MOVE')).toHaveLength(1);
      expect(state.jobs).toHaveLength(1);
    } finally {
      await later?.catch(() => undefined);
      await first.db.transaction(async (tx) => {
        const { events, jobs } = await snapshot(tx, f);
        const journalIds = events.flatMap((event) => (event.journalId ? [event.journalId] : []));
        const jobIds = jobs.map((job) => job.id);

        await tx.delete(wmsTables.movementWorkLogs).where(eq(wmsTables.movementWorkLogs.warehouseId, f.warehouseId));
        await tx.delete(wmsTables.movementJobLines).where(inArray(wmsTables.movementJobLines.jobId, jobIds));
        await tx.delete(wmsTables.movementJobs).where(inArray(wmsTables.movementJobs.id, jobIds));
        await tx.delete(wmsTables.stockLedgers).where(eq(wmsTables.stockLedgers.skuId, f.skuId));
        await tx.delete(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, f.skuId));
        await tx.delete(wmsTables.stockJournals).where(inArray(wmsTables.stockJournals.id, journalIds));
        await tx
          .delete(wmsTables.inventoryIdempotencyRequests)
          .where(eq(wmsTables.inventoryIdempotencyRequests.key, dto.idempotencyKey));
        await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.id, f.skuId));
        await tx.delete(wmsTables.locations).where(eq(wmsTables.locations.warehouseId, f.warehouseId));
        await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, f.holderId));
        await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, f.warehouseId));
      });
    }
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

        await waitUntilBlocked(tx, peer.pid);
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
