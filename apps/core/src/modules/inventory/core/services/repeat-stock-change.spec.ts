import { randomUUID } from 'crypto';
import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { InboundService } from '../../inbound/services/inbound.service';
import { SimpleInboundDto } from '../../inbound/dto/simple-inbound.dto';
import { InventoryController } from '../controllers/inventory.controller';
import { AdjustStockDto } from '../dto/inventory/adjust-stock.dto';
import { computeRequestHash, InventoryIdempotencyService } from './inventory-idempotency.service';
import { InventoryCommandService } from './inventory-command.service';
import { assertNoRecentSameStockChange, RecentSameStockChangeError } from './repeat-stock-change';

const WAREHOUSE = '11111111-1111-4111-8111-111111111111';
const SKU = '22222222-2222-4222-8222-222222222222';
const OTHER_SKU = '33333333-3333-4333-8333-333333333333';
const KNOWN = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-23T03:00:00.000Z');
const HIT = { eventId: randomUUID(), skuId: SKU, quantity: 3, occurredAt: new Date('2026-12-23T02:57:00.000Z') };

function fakeTx(rows: unknown[]) {
  const wheres: SQL[] = [];
  const limits: number[] = [];
  const tx = {
    select: () => ({
      from: () => ({
        where: (where: SQL) => {
          wheres.push(where);

          return {
            getSQL: () => where,
            orderBy: () => ({
              limit: (max: number) => {
                limits.push(max);

                return Promise.resolve(rows);
              },
            }),
          };
        },
      }),
    }),
  };

  return { tx: tx as unknown as DbTx, wheres, limits };
}

const lookupOf = (wheres: SQL[]) => new PgDialect().sqlToQuery(wheres[wheres.length - 1]);

describe('assertNoRecentSameStockChange', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  const check = (tx: DbTx, over: Partial<Parameters<typeof assertNoRecentSameStockChange>[1]> = {}) =>
    assertNoRecentSameStockChange(tx, {
      direction: 'in',
      warehouseId: WAREHOUSE,
      lines: [{ skuId: SKU, quantity: 3 }],
      knownEventIds: [],
      ...over,
    });

  it('같은 기록이 있으면 코드와 기록을 담아 거절한다', async () => {
    const error: unknown = await check(fakeTx([HIT]).tx).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(RecentSameStockChangeError);
    expect(error).toMatchObject({
      details: { recentSameStockChanges: [{ ...HIT, occurredAt: '2026-12-23T02:57:00.000Z' }] },
    });
    expect((error as RecentSameStockChangeError).getErrorCode()).toBe('RECENT_SAME_STOCK_CHANGE');
    expect((error as RecentSameStockChangeError).getHttpStatus()).toBe(409);
  });

  it('없으면 지나간다', async () => {
    await expect(check(fakeTx([]).tx)).resolves.toBeUndefined();
  });

  it('입고는 그 창고로 들어온, 같은 수량의, 60분 안의, 되돌리지 않은 기록만 본다', async () => {
    const { tx, wheres, limits } = fakeTx([]);
    await check(tx);
    const { sql, params } = lookupOf(wheres);

    expect(sql).toContain('"stock_events"."to_warehouse_id" = ');
    expect(sql).toContain('"stock_events"."sku_id" = ');
    expect(sql).toContain('"stock_events"."quantity" = ');
    expect(sql).toContain('"stock_events"."occurred_at" >= ');
    expect(sql).toContain('"stock_events"."voided_by_event_id" is null');
    expect(sql).toContain('"stock_events"."reversal_of_event_id" is null');
    expect(sql).toContain('"stock_events"."corrects_event_id" is null');
    expect(sql).toContain('not exists');
    expect(sql).not.toContain('not in');
    expect(sql).not.toContain('"reason"');
    expect(params).toEqual(
      expect.arrayContaining(['RECEIVE', 'POSTED', WAREHOUSE, SKU, 3, '2026-12-23T02:00:00.000Z']),
    );
    expect(limits).toEqual([1000]);
  });

  it('출고는 그 창고에서 출고 사유로 뺀 기록만 본다', async () => {
    const { tx, wheres } = fakeTx([]);
    await check(tx, { direction: 'out' });
    const { sql, params } = lookupOf(wheres);

    expect(sql).toContain('"stock_events"."from_warehouse_id" = ');
    expect(sql).toContain('"stock_events"."reason" like ');
    expect(params).toEqual(expect.arrayContaining(['ADJUST_DOWN', '출고%']));
  });

  it('이미 아는 기록은 뺀다', async () => {
    const { tx, wheres } = fakeTx([]);
    await check(tx, { knownEventIds: [KNOWN] });
    const { sql, params } = lookupOf(wheres);

    expect(sql).toContain('"stock_events"."id" not in ');
    expect(params).toContain(KNOWN);
  });

  it('줄마다 상품과 수량을 짝지어 보고, 같은 줄은 한 번만 본다', async () => {
    const { tx, wheres } = fakeTx([]);
    await check(tx, {
      lines: [
        { skuId: SKU, quantity: 3 },
        { skuId: SKU, quantity: 3 },
        { skuId: OTHER_SKU, quantity: 5 },
      ],
    });
    const { params } = lookupOf(wheres);

    expect(params.filter((value) => [SKU, OTHER_SKU, 3, 5].includes(value as string))).toEqual([SKU, 3, OTHER_SKU, 5]);
  });

  it('줄이 없으면 읽지 않는다', async () => {
    const { tx, wheres } = fakeTx([HIT]);

    await expect(check(tx, { lines: [] })).resolves.toBeUndefined();
    expect(wheres).toEqual([]);
  });
});

describe('repeatCheck 요청 칸', () => {
  const inboundOf = (extra: object) =>
    plainToInstance(SimpleInboundDto, {
      warehouseId: WAREHOUSE,
      items: [{ skuId: SKU, quantity: 1 }],
      idempotencyKey: 'k',
      ...extra,
    });
  const adjustOf = (extra: object) =>
    plainToInstance(AdjustStockDto, { skuId: SKU, warehouseId: WAREHOUSE, delta: -1, reason: '출고', ...extra });

  it.each([
    ['입고', inboundOf],
    ['조정', adjustOf],
  ])('%s: 안 보내면 요청 지문이 그대로고, 보내면 아는 기록 목록을 검사한다', (_name, dtoOf) => {
    expect(JSON.stringify(dtoOf({}))).not.toContain('repeatCheck');
    expect(validateSync(dtoOf({}))).toHaveLength(0);
    expect(validateSync(dtoOf({ repeatCheck: { knownEventIds: [] } }))).toHaveLength(0);
    expect(validateSync(dtoOf({ repeatCheck: { knownEventIds: [KNOWN] } }))).toHaveLength(0);

    for (const repeatCheck of [
      true,
      [],
      {},
      { knownEventIds: ['e-1'] },
      { knownEventIds: Array.from({ length: 1001 }, () => KNOWN) },
    ]) {
      expect(validateSync(dtoOf({ repeatCheck }))).toHaveLength(1);
    }
  });
});

describe('repeatCheck 를 조정에 넘기기', () => {
  const adjustUp = jest.fn().mockResolvedValue({ eventId: 'up' });
  const adjustDown = jest.fn().mockResolvedValue({ eventId: 'down' });
  const repeatCheck = { knownEventIds: [KNOWN] };
  const body = (delta: number, extra: object = {}): AdjustStockDto => ({
    skuId: SKU,
    warehouseId: WAREHOUSE,
    delta,
    reason: '출고',
    idempotencyKey: 'k',
    ...extra,
  });

  beforeEach(() => jest.clearAllMocks());

  const controllerWith = (idempotency: object) =>
    new InventoryController({} as never, { adjustUp, adjustDown } as never, idempotency as never);
  const passing = {
    withStockEventKey: (_key: string, work: (tx: unknown) => unknown) => work('tx'),
    withIdempotency: (_endpoint: string, _key: string, _body: unknown, work: (tx: unknown) => unknown) => work('tx'),
  };

  it.each([
    ['v1', undefined],
    ['v2', 2],
  ])('%s: 빼는 조정에만 넘긴다', async (_name, contractVersion) => {
    const controller = controllerWith(passing);
    const user = { userId: 'actor' };

    await controller.adjustStockQuantity(body(-3, { repeatCheck, contractVersion }), user);
    await controller.adjustStockQuantity(body(3, { repeatCheck, contractVersion }), user);

    expect(adjustDown).toHaveBeenCalledWith(expect.objectContaining({ quantity: 3, repeatCheck }), 'tx');
    expect(adjustUp.mock.calls[0]).toEqual([expect.not.objectContaining({ repeatCheck }), 'tx']);
  });

  it('이미 반영한 키면 되풀이를 보기 전에 그 이벤트를 돌려준다', async () => {
    const trx = {
      execute: jest.fn().mockResolvedValue([]),
      select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve([{ id: 'applied' }]) }) }) }),
    };
    const idempotency = new InventoryIdempotencyService({
      run: (work: (tx: unknown) => unknown) => work(trx),
    } as never);

    await expect(controllerWith(idempotency).adjustStockQuantity(body(-3, { repeatCheck }))).resolves.toEqual({
      eventId: 'applied',
    });
    expect(adjustDown).not.toHaveBeenCalled();
  });
});

describe('InventoryCommandService.adjustDown 되풀이 확인', () => {
  const build = (applied: unknown[]) => {
    const steps: string[] = [];
    const { tx } = fakeTx([HIT]);
    const trx = {
      execute: () => {
        steps.push('lock');

        return Promise.resolve([]);
      },
      select: () => ({
        from: () => ({
          where: (where: SQL) => ({
            getSQL: () => where,
            limit: () => {
              steps.push('replay');

              return Promise.resolve(applied);
            },
            orderBy: () => {
              steps.push('repeat');

              return tx.select().from(wmsTables.stockEvents).where(where).orderBy(wmsTables.stockEvents.id);
            },
          }),
        }),
      }),
    };
    const createEvent = jest.fn();
    const command = new InventoryCommandService(
      { run: (work: (tx: unknown) => unknown) => work(trx) } as never,
      { lockAllocationBoxes: jest.fn(), createEvent } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const run = () =>
      command.adjustDown({
        skuId: SKU,
        warehouseId: WAREHOUSE,
        quantity: 3,
        idempotencyKey: 'k',
        reason: '출고',
        repeatCheck: { knownEventIds: [] },
      });

    return { run, steps, createEvent };
  };

  it('재고를 잠그고 같은 키를 본 뒤, 쓰기 전에 거절한다', async () => {
    const { run, steps, createEvent } = build([]);

    await expect(run()).rejects.toBeInstanceOf(RecentSameStockChangeError);
    expect(steps).toEqual(['lock', 'replay', 'repeat']);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('같은 키가 이미 반영됐으면 되풀이를 보지 않는다', async () => {
    const { run, steps } = build([{ id: 'applied' }]);

    await expect(run()).resolves.toEqual({ eventId: 'applied' });
    expect(steps).toEqual(['lock', 'replay']);
  });
});

describe('InboundService 되풀이 확인', () => {
  const dto: SimpleInboundDto = {
    warehouseId: WAREHOUSE,
    items: [{ skuId: SKU, quantity: 3 }],
    idempotencyKey: 'k',
    repeatCheck: { knownEventIds: [KNOWN] },
  };
  const serviceWith = (idempotency: object, recordArrival: jest.Mock) =>
    new InboundService(
      {} as never,
      { findById: jest.fn().mockResolvedValue({}) } as never,
      {} as never,
      idempotency as never,
      { recordArrival } as never,
    );

  it.each(['simpleInbound', 'simpleInboundFullscan'] as const)('%s: 보낸 요청만 커널에 넘긴다', async (method) => {
    const recordArrival = jest.fn().mockResolvedValue({ receipt: {}, lines: [] });
    const service = serviceWith(
      { withIdempotency: (_e: string, _k: string, _b: unknown, work: (tx: unknown) => unknown) => work({}) },
      recordArrival,
    );
    const { repeatCheck, ...plain } = dto;

    await service[method](dto);
    await service[method](plain);

    expect(recordArrival).toHaveBeenNthCalledWith(1, expect.objectContaining({ repeatCheck }), {});
    expect(recordArrival).toHaveBeenNthCalledWith(2, expect.not.objectContaining({ repeatCheck }), {});
  });

  it('전수조사 입고는 되풀이 확인을 부탁한 요청만 거절을 기억한다', async () => {
    const withIdempotency = jest.fn().mockResolvedValue({});
    const service = serviceWith({ withIdempotency }, jest.fn());
    const sentWith = (options?: { rememberRejection: true }): [unknown, ...unknown[]] => [
      expect.any(String),
      dto.idempotencyKey,
      expect.anything(),
      expect.any(Function),
      undefined,
      options,
    ];

    await service.simpleInboundFullscan(dto);
    await service.simpleInboundFullscan({ ...dto, repeatCheck: undefined });

    expect(withIdempotency).toHaveBeenNthCalledWith(1, ...sentWith({ rememberRejection: true }));
    expect(withIdempotency).toHaveBeenNthCalledWith(2, ...sentWith());
  });

  it('이미 반영한 키면 되풀이를 보기 전에 저장한 응답을 돌려준다', async () => {
    const stored = { requestHash: computeRequestHash(dto), response: { receipt: { id: 'r-1' }, lines: [] } };
    const trx = {
      execute: jest.fn().mockResolvedValue([]),
      insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: () => Promise.resolve([]) }) }) }),
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () => Promise.resolve(table === wmsTables.inventoryIdempotencyRequests ? [stored] : []),
          }),
        }),
      }),
    };
    const recordArrival = jest.fn();
    const idempotency = new InventoryIdempotencyService({
      run: (work: (tx: unknown) => unknown) => work(trx),
    } as never);

    await expect(serviceWith(idempotency, recordArrival).simpleInbound(dto)).resolves.toEqual(stored.response);
    expect(recordArrival).not.toHaveBeenCalled();
  });
});
