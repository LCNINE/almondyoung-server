import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { and, eq, inArray } from 'drizzle-orm';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { ApplicationException } from '@app/shared';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { InventoryController } from '../controllers/inventory.controller';
import { InventoryCommandService } from './inventory-command.service';
import { LocationService } from './location.service';
import { StockEventStore } from '../repositories/stock-event.store';
import { DeferredStockAllocation } from '../../shared/ports/stock-allocation.port';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { InventoryIdempotencyService } from './inventory-idempotency.service';
import { StockEventService } from './stock-event.service';
import { StockAllocationBusyError } from '../../../fulfillment/stock-allocation/allocation-locks';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('adjust idempotency (DB integration, committed rows with unique suffix)', () => {
  jest.setTimeout(120_000);
  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let controller: InventoryController;
  let command: InventoryCommandService;
  let idempotency: InventoryIdempotencyService;
  let dbService: DbService<typeof wmsSchema>;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 4 });
    db = drizzle(sql, { schema: wmsSchema });
    dbService = {
      db,
      run: async (fn: (t: DbTx) => Promise<unknown>, t?: DbTx) => (t ? fn(t) : db.transaction(fn)),
    } as unknown as DbService<typeof wmsSchema>;
    const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, outbox);
    const eventStore = new StockEventStore(dbService, sellable, new DeferredStockAllocation());
    const location = new LocationService(dbService);
    command = new InventoryCommandService(dbService, eventStore, outbox, location);
    const stockEvent = new StockEventService(dbService, eventStore, command);
    idempotency = new InventoryIdempotencyService(dbService);
    controller = new InventoryController(stockEvent, command, idempotency);
  });
  afterAll(async () => {
    await sql.end();
  });

  // 멱등성은 커밋된 unique 제약을 통해서만 관측되므로 rollback-only 로는 검증할 수 없다.
  // 고유 접미사 행만 남긴다 (docs/local-dev.md 의 커밋형 스펙과 같은 취급).
  async function seed() {
    const [warehouse] = await db
      .insert(wmsTables.warehouses)
      .values({ name: `it-idem-wh-${randomUUID().slice(0, 8)}` })
      .returning();
    const [holder] = await db
      .insert(wmsTables.holders)
      .values({ name: `it-idem-h-${randomUUID().slice(0, 8)}` })
      .returning();
    const [sku] = await db
      .insert(wmsTables.skus)
      .values({ name: 'it-idem-sku', code: `IT-IDEM-${randomUUID()}`, holderId: holder.id })
      .returning();
    const [loc] = await db
      .insert(wmsTables.locations)
      .values({
        warehouseId: warehouse.id,
        code: `IT-IDEM-LOC-${randomUUID().slice(0, 8)}`,
        locationType: 'zone',
      })
      .returning();
    return { warehouse, sku, loc };
  }

  async function onHand(skuId: string, warehouseId: string, locationId: string) {
    const [row] = await db
      .select({ qty: wmsTables.stockLedgers.qty })
      .from(wmsTables.stockLedgers)
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, skuId),
          eq(wmsTables.stockLedgers.warehouseId, warehouseId),
          eq(wmsTables.stockLedgers.locationId, locationId),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
        ),
      )
      .limit(1);
    return row?.qty ?? 0;
  }

  it('같은 idempotencyKey 로 두 번 조정해도 원장은 한 번만 움직인다', async () => {
    const { warehouse, sku, loc } = await seed();
    const key = `it-adjust-${randomUUID()}`;
    const body = {
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 5,
      reason: '발견',
      idempotencyKey: key,
    };

    await controller.adjustStockQuantity(body);
    await controller.adjustStockQuantity(body);

    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(5);
  });

  it('키가 다르면 각각 적용된다', async () => {
    const { warehouse, sku, loc } = await seed();
    const base = { skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id, delta: 3, reason: '발견' };

    await controller.adjustStockQuantity({ ...base, idempotencyKey: `it-adjust-${randomUUID()}` });
    await controller.adjustStockQuantity({ ...base, idempotencyKey: `it-adjust-${randomUUID()}` });

    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(6);
  });

  it('키가 없으면 매번 적용된다 (기존 호출자 동작 불변)', async () => {
    const { warehouse, sku, loc } = await seed();
    const body = { skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id, delta: 2, reason: '발견' };

    await controller.adjustStockQuantity(body);
    await controller.adjustStockQuantity(body);

    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(4);
  });

  // adjustDown 은 재고 부족 검증·위치 선택이 createEvent 의 dedupe 보다 먼저 실행돼,
  // 재시도가 (이미 감소한) ledger 를 다시 읽고 400 을 던지는 문제가 있었다 (리뷰 지적).
  // adjustUp/adjustDown 진입부에 조기 멱등 가드를 추가해 흡수한다.
  it('adjustDown 멱등 재시도 — 완전히 소진해도 두 번째 호출은 에러 없이 흡수된다 (원장 1회만 감소)', async () => {
    const { warehouse, sku, loc } = await seed();
    await controller.adjustStockQuantity({
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 5,
      reason: '입고',
    });
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(5);

    const key = `it-adjustdown-${randomUUID()}`;
    const body = {
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: -5,
      reason: '파손',
      idempotencyKey: key,
    };

    await controller.adjustStockQuantity(body);
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(0);

    // 재시도: 첫 호출로 이미 0 까지 소진된 상태에서 같은 키로 다시 -5 를 보내도
    // (수정 전에는 "재고가 부족합니다" 400 이 났다) 에러 없이 흡수돼야 한다.
    await expect(controller.adjustStockQuantity(body)).resolves.toBeDefined();
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(0);
  });

  it('adjustDown 키가 다르면 각각 적용된다', async () => {
    const { warehouse, sku, loc } = await seed();
    await controller.adjustStockQuantity({
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 10,
      reason: '입고',
    });

    const base = { skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id, delta: -3, reason: '파손' };
    await controller.adjustStockQuantity({ ...base, idempotencyKey: `it-adjustdown-${randomUUID()}` });
    await controller.adjustStockQuantity({ ...base, idempotencyKey: `it-adjustdown-${randomUUID()}` });

    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(4); // 10-3-3
  });

  it('adjustDown 키가 없으면 매번 적용된다 (기존 동작 불변)', async () => {
    const { warehouse, sku, loc } = await seed();
    await controller.adjustStockQuantity({
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 10,
      reason: '입고',
    });

    const body = { skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id, delta: -2, reason: '파손' };
    await controller.adjustStockQuantity(body);
    await controller.adjustStockQuantity(body);

    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(6); // 10-2-2
  });
  it('v2 rejects reuse with changed delta without an additional ledger write', async () => {
    const { warehouse, sku, loc } = await seed();
    const body = {
      contractVersion: 2,
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 5,
      reason: 'found',
      idempotencyKey: randomUUID(),
    };
    const call = controller.adjustStockQuantity.bind(controller) as (...args: unknown[]) => Promise<unknown>;
    await call(body, { id: '00000000-0000-4000-8000-000000000001' });
    await expect(call({ ...body, delta: 6 }, { id: '00000000-0000-4000-8000-000000000001' })).rejects.toMatchObject({
      message: expect.any(String),
    });
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(5);
  });

  it.each(['warehouseId', 'locationId', 'skuId', 'delta', 'reason', 'actor'])(
    'v2 conflicts on changed %s and preserves quantity',
    async (field) => {
      const { warehouse, sku, loc } = await seed();
      const dto = {
        contractVersion: 2,
        idempotencyKey: randomUUID(),
        skuId: sku.id,
        warehouseId: warehouse.id,
        locationId: loc.id,
        delta: 5,
        reason: 'found',
      };
      const actor = { id: randomUUID() };
      await controller.adjustStockQuantity(dto, actor);
      const changed = field === 'actor' ? dto : { ...dto, [field]: field === 'delta' ? -5 : randomUUID() };
      const attempt = controller.adjustStockQuantity(changed, field === 'actor' ? { id: randomUUID() } : actor);
      await expect(attempt).rejects.toMatchObject({ getErrorCode: expect.any(Function) });
      expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(5);
    },
  );

  it('v2 concurrent delivery applies once and replay survives depleted stock', async () => {
    const { warehouse, sku, loc } = await seed();
    const dto = {
      contractVersion: 2,
      idempotencyKey: randomUUID(),
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: loc.id,
      delta: 5,
      reason: 'found',
    };
    const actor = { id: randomUUID() };
    const [a, b] = await Promise.all([
      controller.adjustStockQuantity(dto, actor),
      controller.adjustStockQuantity(dto, actor),
    ]);
    expect(a).toEqual(b);
    const down = { ...dto, idempotencyKey: randomUUID(), delta: -5 };
    const result = await controller.adjustStockQuantity(down, actor);
    await expect(controller.adjustStockQuantity(down, actor)).resolves.toEqual(result);
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(0);
  });

  const ABANDONED = '이미 거절된 요청이에요. 필요하면 새로 해 주세요.';
  const codeOf = (error: unknown) => (error instanceof ApplicationException ? error.getErrorCode() : undefined);
  const failureOf = (attempt: Promise<unknown>) =>
    attempt.then(
      () => undefined,
      (error: unknown) => error,
    );
  const expectAbandoned = async (attempt: Promise<unknown>) => {
    const error = await failureOf(attempt);

    expect(codeOf(error)).toBe('OPERATION_ABANDONED');
    expect(error).toMatchObject({ message: ABANDONED });
  };
  const rejectedKeys = (keys: string[]) =>
    db
      .select({ key: wmsTables.abandonedOperationKeys.operationKey, by: wmsTables.abandonedOperationKeys.abandonedBy })
      .from(wmsTables.abandonedOperationKeys)
      .where(inArray(wmsTables.abandonedOperationKeys.operationKey, keys));

  describe.each([1, 2])('거절한 조정의 키 (계약 v%i)', (contractVersion) => {
    const actor = { id: '00000000-0000-4000-8000-000000000001' };

    async function world() {
      const { warehouse, sku, loc } = await seed();
      const base = { contractVersion, skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id, reason: '출고' };

      return {
        body: (delta: number, expectedQuantity?: number) => ({
          ...base,
          delta,
          expectedQuantity,
          idempotencyKey: randomUUID(),
        }),
        qty: () => onHand(sku.id, warehouse.id, loc.id),
        fill: (delta: number) =>
          controller.adjustStockQuantity({ ...base, delta, idempotencyKey: randomUUID() }, actor),
      };
    }

    it('재고가 모자라 거절한 요청은 재고를 채운 뒤 다시 와도 반영하지 않는다', async () => {
      const { body, qty, fill } = await world();
      const dto = body(-3);
      const first = await failureOf(controller.adjustStockQuantity(dto, actor));

      expect(first).toBeInstanceOf(BadRequestException);
      expect(first).toMatchObject({ message: '재고가 부족합니다. 해당 위치 ON_HAND 0 < 차감 요청 3' });
      expect(await rejectedKeys([dto.idempotencyKey])).toEqual([{ key: dto.idempotencyKey, by: 'system:rejected' }]);

      await fill(5);
      await expectAbandoned(controller.adjustStockQuantity(dto, actor));
      await expectAbandoned(controller.adjustStockQuantity(dto, actor));
      expect(await qty()).toBe(5);

      const left = await db
        .select()
        .from(wmsTables.inventoryIdempotencyRequests)
        .where(eq(wmsTables.inventoryIdempotencyRequests.key, dto.idempotencyKey));

      expect(left).toEqual([]);
    });

    it('재고가 바뀌어 거절한 요청은 수량이 맞게 된 뒤 다시 와도 반영하지 않는다', async () => {
      const { body, qty, fill } = await world();
      const dto = body(-2, 5);

      await fill(4);

      const first = await failureOf(controller.adjustStockQuantity(dto, actor));

      if (!(first instanceof HttpException)) throw new Error('HttpException 이어야 한다');

      expect(first.getStatus()).toBe(409);
      expect(first.getResponse()).toMatchObject({ code: 'STOCK_QUANTITY_CHANGED' });

      await fill(1);
      await expectAbandoned(controller.adjustStockQuantity(dto, actor));
      expect(await qty()).toBe(5);
    });

    it('같은 키 둘이 동시에 와서 거절되면 반영은 0번이다', async () => {
      const { body, qty, fill } = await world();
      const dto = body(-3);
      const failures = await Promise.all([
        failureOf(controller.adjustStockQuantity(dto, actor)),
        failureOf(controller.adjustStockQuantity(dto, actor)),
      ]);

      expect(failures.filter((error) => error instanceof BadRequestException)).toHaveLength(1);
      expect(failures.filter((error) => codeOf(error) === 'OPERATION_ABANDONED')).toHaveLength(1);

      await fill(5);
      await expectAbandoned(controller.adjustStockQuantity(dto, actor));
      expect(await qty()).toBe(5);
    });

    it('거절되는 동안 기다리던 같은 키는 그 사이 재고가 차도 반영되지 않는다', async () => {
      const { body, qty, fill } = await world();
      const dto = body(-3);
      const original = command.adjustDown.bind(command);
      let entered!: () => void;
      let release!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const hold = new Promise<void>((resolve) => (release = resolve));
      const spy = jest.spyOn(command, 'adjustDown').mockImplementationOnce(async (input, tx) => {
        try {
          return await original(input, tx);
        } finally {
          entered();
          await hold;
        }
      });

      try {
        const first = failureOf(controller.adjustStockQuantity(dto, actor));

        await inside;

        const second = failureOf(controller.adjustStockQuantity(dto, actor));
        const early = await Promise.race([
          second.then(() => 'done'),
          new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
        ]);

        expect(early).toBe('waiting');

        const filling = fill(5);

        release();
        expect(await first).toBeInstanceOf(BadRequestException);
        expect(codeOf(await second)).toBe('OPERATION_ABANDONED');
        await filling;
        expect(await qty()).toBe(5);
      } finally {
        release();
        spy.mockRestore();
      }
    });

    it('반영된 키는 다시 와도 같은 eventId 이고 원장은 한 번만 바뀐다', async () => {
      const { body, qty, fill } = await world();

      await fill(5);

      const dto = body(-5, 5);
      const first = await controller.adjustStockQuantity(dto, actor);

      expect(first.eventId).toEqual(expect.any(String));
      await expect(controller.adjustStockQuantity(dto, actor)).resolves.toEqual(first);
      expect(await qty()).toBe(0);
      expect(await rejectedKeys([dto.idempotencyKey])).toEqual([]);
    });
  });

  it('다른 작업으로 이미 반영된 키는 거절 기록이 덮지 않는다', async () => {
    const { warehouse, sku, loc } = await seed();
    const key = randomUUID();
    const applied = () => idempotency.withIdempotency('inbound.simple.v2', key, { key }, async () => ({ ok: true }));

    await applied();
    await expect(
      controller.adjustStockQuantity({
        skuId: sku.id,
        warehouseId: warehouse.id,
        locationId: loc.id,
        delta: -1,
        reason: '출고',
        idempotencyKey: key,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await rejectedKeys([key])).toEqual([]);
    await expect(applied()).resolves.toEqual({ ok: true });
  });

  it('부르는 쪽이 트랜잭션을 넘기면 거절을 기억하지 않는다', async () => {
    const key = randomUUID();
    const call = (handler: () => Promise<{ ok: boolean }>) =>
      db.transaction((tx) =>
        idempotency.withIdempotency('inbound.simple.v2', key, { key }, handler, tx, { rememberRejection: true }),
      );

    await expect(call(() => Promise.reject(new BadRequestException('거절')))).rejects.toThrow('거절');
    expect(await rejectedKeys([key])).toEqual([]);
    await expect(call(async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });

  it('켜지 않은 요청은 거절 뒤에도 같은 키로 성공한다', async () => {
    const key = randomUUID();
    const call = (handler: () => Promise<{ ok: boolean }>) =>
      idempotency.withIdempotency('movement.move.v2', key, { key }, handler);

    await expect(call(() => Promise.reject(new BadRequestException('거절')))).rejects.toThrow('거절');
    expect(await rejectedKeys([key])).toEqual([]);
    await expect(call(async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });

  const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });

  it.each([
    ['배정 잠금 다툼', new StockAllocationBusyError('lock-attempts')],
    ['교착', new Error('Failed query', { cause: deadlock })],
    ['감싼 교착', new BadRequestException('실패', { cause: new Error('Failed query', { cause: deadlock }) })],
    ['Error 가 아닌 cause 의 교착', new BadRequestException('실패', { cause: { cause: { code: '40P01' } } })],
    ['서버 오류', new Error('boom')],
    ['5xx', new HttpException('잠시 뒤', 503)],
    ['403', new ForbiddenException()],
    ['401', new HttpException('로그인', 401)],
    ['408', new HttpException('시간 초과', 408)],
    ['429', new HttpException('너무 잦음', 429)],
  ])('%s 은 기억하지 않아 같은 키로 성공할 수 있다', async (_name, error) => {
    const keys = [randomUUID(), randomUUID()];
    const requests = [
      (handler: () => Promise<{ eventId: string }>) =>
        idempotency.withIdempotency('inventory.adjust.v2', keys[0], {}, handler, undefined, {
          rememberRejection: true,
        }),
      (handler: () => Promise<{ eventId: string }>) => idempotency.withStockEventKey(keys[1], handler),
    ];

    for (const request of requests) {
      expect(await failureOf(request(() => Promise.reject(error)))).toBe(error);
      await expect(request(async () => ({ eventId: 'e' }))).resolves.toEqual({ eventId: 'e' });
    }

    expect(await rejectedKeys(keys)).toEqual([]);
  });

  it.each([
    ['404', new NotFoundException('없음')],
    ['422', new HttpException('처리할 수 없음', 422)],
  ])('%s 거절도 기억하고 원래 오류를 그대로 던진다', async (_name, error) => {
    const key = randomUUID();
    const request = () =>
      idempotency.withIdempotency('inventory.adjust.v2', key, {}, () => Promise.reject(error), undefined, {
        rememberRejection: true,
      });

    expect(await failureOf(request())).toBe(error);
    await expectAbandoned(request());
  });

  it('다른 내용으로 키를 다시 쓴 거절은 기억하지 않는다', async () => {
    const key = randomUUID();
    const request = (body: unknown) =>
      idempotency.withIdempotency('inventory.adjust.v2', key, body, async () => ({ ok: true }), undefined, {
        rememberRejection: true,
      });

    await request({ a: 1 });
    expect(codeOf(await failureOf(request({ a: 2 })))).toBe('OPERATION_PAYLOAD_MISMATCH');
    expect(await rejectedKeys([key])).toEqual([]);
    await expect(request({ a: 1 })).resolves.toEqual({ ok: true });
  });

  it('실사가 직접 부른 조정은 거절 뒤에도 같은 키로 반영된다', async () => {
    const { warehouse, sku, loc } = await seed();
    const at = { skuId: sku.id, warehouseId: warehouse.id, locationId: loc.id };
    const input = { ...at, quantity: 2, idempotencyKey: `stocktaking:${randomUUID()}` };

    await expect(command.adjustDown(input)).rejects.toBeInstanceOf(BadRequestException);
    expect(await rejectedKeys([input.idempotencyKey])).toEqual([]);

    await command.adjustUp({ ...at, quantity: 5 });
    await command.adjustDown(input);
    expect(await onHand(sku.id, warehouse.id, loc.id)).toBe(3);
  });

  it('정리 크론은 30일 지난 서버 거절만 지우고 관리자가 버린 키는 남긴다', async () => {
    const [old, recent, manager] = [randomUUID(), randomUUID(), randomUUID()];
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

    class Rollback extends Error {}

    // 크론은 만료 행을 모두 지우므로 다른 데이터가 남도록 되돌리는 트랜잭션 안에서 돌린다
    await expect(
      db.transaction(async (tx) => {
        const keys = wmsTables.abandonedOperationKeys;

        await tx.insert(keys).values([
          { operationKey: old, abandonedBy: 'system:rejected', abandonedAt: daysAgo(31) },
          { operationKey: recent, abandonedBy: 'system:rejected', abandonedAt: daysAgo(29) },
          { operationKey: manager, abandonedBy: 'manager-1', abandonedAt: daysAgo(31) },
        ]);

        const run = jest.spyOn(dbService, 'run').mockImplementation((fn) => fn(tx));

        try {
          await idempotency.purgeExpired();
        } finally {
          run.mockRestore();
        }

        const left = await tx
          .select({ key: keys.operationKey })
          .from(keys)
          .where(inArray(keys.operationKey, [old, recent, manager]));

        expect(left.map(({ key }) => key).sort()).toEqual([recent, manager].sort());

        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    expect(await rejectedKeys([old, recent, manager])).toEqual([]);
  });
});
