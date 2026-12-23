import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { wmsTables } from '../../schema/inventory.schema';
import { changeUsualShelf, rememberInboundShelves } from '../../core/services/usual-shelf';
import { ShelfHistoryQueryDto } from '../dto/shelf-history.dto';
import { ChangeUsualShelfDto } from '../dto/usual-shelf.dto';
import { MovementService } from './movement.service';

const steps: string[] = [];

jest.mock('../../core/services/usual-shelf', () => ({
  changeUsualShelf: jest.fn(),
  rememberInboundShelves: jest.fn(),
}));
jest.mock('../../shared/locks/stock-availability-lock', () => ({
  acquireStockAvailabilityLocks: jest.fn(() => {
    steps.push('stock');

    return Promise.resolve();
  }),
}));
jest.mock('../../product-sellable-quantity/services/product-variant-lock', () => ({
  lockProductVariantsForSkus: jest.fn(() => {
    steps.push('variant');

    return Promise.resolve();
  }),
}));

const SKU = 'abcdef11-1111-4111-8111-111111111111';
const SKU_2 = '0bcdef11-1111-4111-8111-111111111111';
const WAREHOUSE = 'abcdef22-2222-4222-8222-222222222222';
const OTHER_WAREHOUSE = 'abcdef22-2222-4222-8222-222222222223';
const FROM = 'abcdef33-3333-4333-8333-333333333333';
const FROM_2 = 'abcdef33-3333-4333-8333-333333333334';
const TO = 'abcdef44-4444-4444-8444-444444444444';
const ACTOR = '55555555-5555-4555-8555-555555555555';

const location = (id: string, extra: object = {}) => ({
  id,
  code: id === TO ? 'B-01-01' : 'A-01-01',
  warehouseId: WAREHOUSE,
  isActive: true,
  isSystem: false,
  ...extra,
});

function build(
  options: { locations?: object[]; onHand?: number; skuExists?: boolean; skuIds?: string[]; stock?: object[] } = {},
) {
  const locations = options.locations ?? [location(FROM), location(FROM_2), location(TO)];
  const inserts: { table: unknown; values: Record<string, unknown> }[] = [];
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        innerJoin: () => ({ where: () => Promise.resolve(options.stock ?? []) }),
        where: () => {
          if (table === wmsTables.skus) {
            return Promise.resolve(options.skuExists === false ? [] : (options.skuIds ?? [SKU]).map((id) => ({ id })));
          }

          if (table === wmsTables.stockLedgers) {
            return { limit: () => Promise.resolve([{ qty: options.onHand ?? 10 }]) };
          }

          return Object.assign(Promise.resolve(locations), {
            orderBy: () => ({
              for: () => {
                steps.push('location');

                return Promise.resolve(locations);
              },
            }),
          });
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserts.push({ table, values });

        return Object.assign(Promise.resolve(), { returning: () => Promise.resolve([{ id: 'row', ...values }]) });
      },
    }),
  };
  type Handler = (trx: unknown) => Promise<unknown>;
  const withIdempotency = jest.fn<Promise<unknown>, [string, string, unknown, Handler, unknown?, unknown?]>(
    (_endpoint, _key, _body, handler) => handler(tx),
  );
  const createEvent = jest.fn<Promise<{ id: string }>, [Record<string, unknown>, unknown]>(() => {
    steps.push('event');

    return Promise.resolve({ id: 'event' });
  });
  const service = new MovementService({} as never, { createEvent } as never, { withIdempotency } as never);

  return { service, tx, withIdempotency, createEvent, inserts };
}

const dtoOf = (extra: Partial<ChangeUsualShelfDto> = {}): ChangeUsualShelfDto => ({
  skuId: SKU,
  warehouseId: WAREHOUSE,
  toLocationId: TO,
  moves: [],
  idempotencyKey: 'k',
  contractVersion: 2,
  ...extra,
});

const twoMoves = [
  { fromLocationId: FROM, quantity: 3 },
  { fromLocationId: FROM_2, quantity: 2 },
];

beforeEach(() => {
  steps.length = 0;
  jest
    .mocked(changeUsualShelf)
    .mockReset()
    .mockImplementation(() => {
      steps.push('sku');

      return Promise.resolve(true);
    });
  jest
    .mocked(rememberInboundShelves)
    .mockReset()
    .mockResolvedValue(new Set([SKU]));
});

describe('MovementService.changeUsualShelf', () => {
  it('선반만 바꾸면 이동 기록 없이 정해진 선반만 바뀐다', async () => {
    const { service, tx, withIdempotency, createEvent, inserts } = build();

    expect(await service.changeUsualShelf(dtoOf(), ACTOR)).toEqual({
      changed: true,
      movedQuantity: 0,
      toCode: 'B-01-01',
    });
    expect(withIdempotency.mock.calls[0].slice(0, 3)).toEqual([
      'movement.usual-shelf.v2',
      'k',
      { actorId: ACTOR, moves: [], skuId: SKU, toLocationId: TO, warehouseId: WAREHOUSE },
    ]);
    expect(jest.mocked(changeUsualShelf)).toHaveBeenCalledWith(tx, {
      skuId: SKU,
      warehouseId: WAREHOUSE,
      locationId: TO,
      actorId: ACTOR,
    });
    expect(createEvent).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it('물건과 함께 옮기면 재고 → 상품변형 → 로케이션을 잠그고 옮긴 뒤 상품 줄을 바꾼다', async () => {
    const { service, createEvent, inserts } = build();

    expect(await service.changeUsualShelf(dtoOf({ moves: twoMoves }), ACTOR)).toMatchObject({
      changed: true,
      movedQuantity: 5,
    });
    expect(steps).toEqual(['stock', 'variant', 'location', 'stock', 'variant', 'location', 'event', 'event', 'sku']);
    expect(createEvent.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({
        fromLocationId: FROM,
        toLocationId: TO,
        quantity: 3,
        transitionType: 'MOVE',
        idempotencyKey: 'movement.usual-shelf.v2:k:0',
        requireNewEvent: true,
      }),
      expect.objectContaining({ fromLocationId: FROM_2, idempotencyKey: 'movement.usual-shelf.v2:k:1' }),
    ]);
    expect(inserts.find(({ table }) => table === wmsTables.stockJournals)?.values).toMatchObject({ actorId: ACTOR });
    expect(inserts.filter(({ table }) => table === wmsTables.movementWorkLogs)).toHaveLength(2);
  });

  it('거절한 키는 기억하게 하고, 받은 트랜잭션을 그대로 넘긴다', async () => {
    const { service, tx, withIdempotency } = build();

    await service.changeUsualShelf(dtoOf(), ACTOR, tx as never);

    expect(withIdempotency.mock.calls[0].slice(4)).toEqual([tx, { rememberRejection: true }]);
  });

  it('uuid 가 아닌 작업자는 요청 지문에만 남고 저널과 작업 기록에는 비운다', async () => {
    const { service, withIdempotency, inserts } = build();

    await service.changeUsualShelf(dtoOf({ moves: twoMoves }), 'service-account');

    expect(withIdempotency.mock.calls[0][2]).toMatchObject({ actorId: 'service-account' });

    for (const recorded of [wmsTables.stockJournals, wmsTables.movementJobs]) {
      const row = inserts.find(({ table }) => table === recorded);

      expect(row).toBeDefined();
      expect(row?.values.actorId).toBeUndefined();
    }
  });

  it('id 의 대소문자가 달라도 같은 상품·창고·선반이다', async () => {
    const { service, tx, createEvent } = build();

    await service.changeUsualShelf(
      dtoOf({
        skuId: SKU.toUpperCase(),
        warehouseId: WAREHOUSE.toUpperCase(),
        toLocationId: TO.toUpperCase(),
        moves: [{ fromLocationId: FROM.toUpperCase(), quantity: 1 }],
      }),
      ACTOR,
    );

    expect(createEvent.mock.calls[0][0]).toMatchObject({ skuId: SKU, fromLocationId: FROM, toLocationId: TO });
    expect(jest.mocked(changeUsualShelf)).toHaveBeenCalledWith(tx, {
      skuId: SKU,
      warehouseId: WAREHOUSE,
      locationId: TO,
      actorId: ACTOR,
    });
  });

  it('이미 그 선반이어도 물건이 있으면 물건만 옮긴다', async () => {
    jest.mocked(changeUsualShelf).mockResolvedValue(false);

    expect(await build().service.changeUsualShelf(dtoOf({ moves: twoMoves }), ACTOR)).toEqual({
      changed: false,
      movedQuantity: 5,
      toCode: 'B-01-01',
    });
  });

  it('이미 그 선반이고 옮길 것도 없으면 409', async () => {
    jest.mocked(changeUsualShelf).mockResolvedValue(false);
    const refused = build().service.changeUsualShelf(dtoOf(), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(ConflictError);
    await expect(refused).rejects.toThrow('이미 정해진 선반이에요');
  });

  it.each([
    ['보낸 것보다 많으면', [{ locationId: FROM, quantity: 4 }]],
    [
      '빠진 선반이 있으면',
      [
        { locationId: FROM, quantity: 3 },
        { locationId: 'elsewhere', quantity: 1 },
      ],
    ],
  ])('지금 재고가 %s 아무것도 옮기지 않고 409', async (_label, stock) => {
    const { service, createEvent } = build({ stock });
    const refused = service.changeUsualShelf(dtoOf({ moves: twoMoves }), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(ConflictError);
    await expect(refused).rejects.toThrow('수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요');
    expect(createEvent).not.toHaveBeenCalled();
    expect(jest.mocked(changeUsualShelf)).not.toHaveBeenCalled();
  });

  it('옮길 것 없이 보내면 남은 재고가 있어도 선반만 바꾼다', async () => {
    const { service, createEvent } = build({ stock: [{ locationId: FROM, quantity: 3 }] });

    expect(await service.changeUsualShelf(dtoOf(), ACTOR)).toMatchObject({ changed: true, movedQuantity: 0 });
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('수량이 모자라면 선반도 바꾸지 않는다', async () => {
    const { service, createEvent } = build({ onHand: 1 });

    await expect(service.changeUsualShelf(dtoOf({ moves: twoMoves }), ACTOR)).rejects.toMatchObject({ status: 400 });
    expect(createEvent).not.toHaveBeenCalled();
    expect(jest.mocked(changeUsualShelf)).not.toHaveBeenCalled();
  });

  it.each([
    ['없는', [location(FROM)]],
    ['다른 창고의', [location(FROM), location(TO, { warehouseId: OTHER_WAREHOUSE })]],
    ['중지된', [location(FROM), location(TO, { isActive: false })]],
    ['시스템 자리인', [location(FROM), location(TO, { isSystem: true })]],
  ])('%s 도착 선반은 400', async (_label, locations) => {
    const refused = build({ locations }).service.changeUsualShelf(dtoOf(), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(BadRequestError);
    await expect(refused).rejects.toThrow('이 선반으로는 바꿀 수 없어요. 선반을 다시 골라 주세요');
    expect(jest.mocked(changeUsualShelf)).not.toHaveBeenCalled();
  });

  it.each([
    [
      '시스템 자리에서 옮기기',
      [location(FROM, { isSystem: true }), location(TO)],
      '입고존 같은 시스템 자리의 재고는 여기서 옮길 수 없어요',
    ],
    [
      '다른 창고 선반에서 옮기기',
      [location(FROM, { warehouseId: OTHER_WAREHOUSE }), location(TO)],
      '이 창고의 선반에 있는 재고만 옮길 수 있어요',
    ],
    ['없는 선반에서 옮기기', [location(TO)], '이 창고의 선반에 있는 재고만 옮길 수 있어요'],
  ])('%s 는 400', async (_label, locations, message) => {
    const { service, createEvent } = build({ locations });
    const refused = service.changeUsualShelf(dtoOf({ moves: [{ fromLocationId: FROM, quantity: 1 }] }), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(BadRequestError);
    await expect(refused).rejects.toThrow(message);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('중지된 선반에 남은 재고는 지금 이동처럼 옮길 수 있다', async () => {
    const { service } = build({ locations: [location(FROM, { isActive: false }), location(TO)] });

    await expect(
      service.changeUsualShelf(dtoOf({ moves: [{ fromLocationId: FROM, quantity: 1 }] }), ACTOR),
    ).resolves.toMatchObject({ movedQuantity: 1 });
  });

  it.each([
    [
      '같은 출발 선반이 겹치면',
      [
        { fromLocationId: FROM, quantity: 1 },
        { fromLocationId: FROM.toUpperCase(), quantity: 1 },
      ],
      '같은 선반을 두 번 보낼 수 없어요',
    ],
    ['출발과 도착이 같으면', [{ fromLocationId: TO, quantity: 1 }], '지금 있는 선반으로는 옮길 수 없어요'],
  ])('%s 멱등 기록 전에 400', async (_label, moves, message) => {
    const { service, withIdempotency } = build();
    const refused = service.changeUsualShelf(dtoOf({ moves }), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(BadRequestError);
    await expect(refused).rejects.toThrow(message);
    expect(withIdempotency).not.toHaveBeenCalled();
  });

  it('옮길 수량 합이 정수 칸을 넘으면 잠그기 전에 400', async () => {
    const { service, withIdempotency } = build();
    const moves = [
      { fromLocationId: FROM, quantity: 2_147_483_647 },
      { fromLocationId: FROM_2, quantity: 1 },
    ];
    const refused = service.changeUsualShelf(dtoOf({ moves }), ACTOR);

    await expect(refused).rejects.toBeInstanceOf(BadRequestError);
    await expect(refused).rejects.toThrow('옮길 수량이 너무 많아요. 수량을 확인해 주세요');
    expect(withIdempotency).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
  });

  it('없는 상품은 404', async () => {
    await expect(build({ skuExists: false }).service.changeUsualShelf(dtoOf(), ACTOR)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('MovementService.moveImmediately 공유 뒤에도 그대로', () => {
  it('이벤트 키는 그대로고 재고 → 상품변형 → 로케이션 순으로 잠그며, 기억한 선반의 작업자는 인증된 사용자다', async () => {
    const { service, tx, createEvent } = build();

    const result = await service.moveImmediately(
      {
        warehouseId: WAREHOUSE,
        idempotencyKey: 'k',
        actorId: 'body-actor',
        lines: [{ skuId: SKU, fromLocationId: FROM, toLocationId: TO, quantity: 1, rememberAsUsual: true }],
      },
      undefined,
    );

    expect(steps).toEqual(['stock', 'variant', 'location', 'event']);
    expect(createEvent.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'movement.move:k:0' });
    expect(createEvent.mock.calls[0][0].requireNewEvent).toBeUndefined();
    expect(jest.mocked(rememberInboundShelves)).toHaveBeenCalledWith(
      tx,
      [{ skuId: SKU, locationId: TO }],
      WAREHOUSE,
      undefined,
    );
    expect(result).toMatchObject({ job: { actorId: 'body-actor', totalQuantity: 1 }, usualShelfSkuIds: [SKU] });
  });
});

describe('MovementService.moveImmediately 수량 합', () => {
  it('정수 칸을 넘으면 잠그기 전에 400', async () => {
    const { service, createEvent } = build({ onHand: 2_147_483_647 });
    const line = { skuId: SKU, toLocationId: TO, quantity: 1_500_000_000 };
    const refused = service.moveImmediately(
      {
        warehouseId: WAREHOUSE,
        idempotencyKey: 'k',
        lines: [
          { ...line, fromLocationId: FROM },
          { ...line, fromLocationId: FROM_2 },
        ],
      },
      ACTOR,
    );

    await expect(refused).rejects.toBeInstanceOf(BadRequestError);
    expect(steps).toEqual([]);
    expect(createEvent).not.toHaveBeenCalled();
  });
});

describe('MovementService.moveImmediately 여러 상품 기억', () => {
  const line = (skuId: string, toLocationId: string, rememberAsUsual = true) => ({
    skuId,
    fromLocationId: FROM,
    toLocationId,
    quantity: 1,
    rememberAsUsual,
  });

  it('모두 옮긴 뒤 입고와 같은 규칙으로 기억하고, 응답은 보낸 줄 순서다', async () => {
    const { service, createEvent } = build({ skuIds: [SKU, SKU_2] });
    jest.mocked(rememberInboundShelves).mockImplementation(() => {
      steps.push('remember');

      return Promise.resolve(new Set([SKU_2, SKU]));
    });

    const result = await service.moveImmediately(
      {
        warehouseId: WAREHOUSE,
        idempotencyKey: 'k',
        lines: [line(SKU, FROM_2), line(SKU, TO), line(SKU_2, TO), line(SKU_2, FROM_2, false)],
      },
      ACTOR,
    );

    expect(createEvent).toHaveBeenCalledTimes(4);
    expect(steps.slice(-2)).toEqual(['event', 'remember']);
    expect(jest.mocked(rememberInboundShelves).mock.calls[0][1]).toEqual([
      { skuId: SKU, locationId: FROM_2 },
      { skuId: SKU, locationId: TO },
      { skuId: SKU_2, locationId: TO },
    ]);
    expect(result.usualShelfSkuIds).toEqual([SKU, SKU_2]);
    expect(result.lines.map((row) => row.skuId)).toEqual([SKU, SKU, SKU_2, SKU_2]);
  });
});

describe('ChangeUsualShelfDto', () => {
  const errorsOf = (extra: object) => validateSync(plainToInstance(ChangeUsualShelfDto, { ...dtoOf(), ...extra }));

  it('옮길 물건 없이도 받는다', () => {
    expect(errorsOf({})).toHaveLength(0);
    expect(errorsOf({ moves: twoMoves })).toHaveLength(0);
  });

  it('버전 자리가 없는 옛 id 도 받는다', () => {
    const old = '00000000-0000-0000-0000-000000000001';

    expect(
      errorsOf({ skuId: old, warehouseId: old, toLocationId: old, moves: [{ fromLocationId: old, quantity: 1 }] }),
    ).toHaveLength(0);
  });

  it.each([[[[]]], [[twoMoves]], [[null]], [['x']], [[twoMoves[0], []]]])(
    '옮길 물건이 객체가 아니면 거절한다: %j',
    (moves) => {
      expect(errorsOf({ moves })).toHaveLength(1);
    },
  );

  it.each([
    ['0', 0],
    ['음수', -1],
    ['소수', 1.5],
    ['글자', '1'],
    ['정수 칸을 넘는 수', 2_147_483_648],
  ])('옮길 수량이 %s 이면 거절한다', (_label, quantity) => {
    expect(errorsOf({ moves: [{ fromLocationId: FROM, quantity }] })).toHaveLength(1);
  });

  it.each([{ moves: undefined }, { toLocationId: 'Z-02-09' }, { contractVersion: undefined }, { idempotencyKey: ' ' }])(
    '%j 는 거절한다',
    (extra) => {
      expect(errorsOf(extra)).toHaveLength(1);
    },
  );
});

describe('ShelfHistoryQueryDto', () => {
  const read = (extra: object) =>
    plainToInstance(ShelfHistoryQueryDto, { skuId: SKU, warehouseId: WAREHOUSE, ...extra });

  it('종류를 안 고르면 전체다', () => {
    expect(validateSync(read({}))).toHaveLength(0);
    expect(read({}).kind).toBe('all');
  });

  it.each([{ kind: 'putaway' }, { skuId: 'x' }, { warehouseId: undefined }, { cursor: ['a', 'b'] }])(
    '%j 는 거절한다',
    (extra) => {
      expect(validateSync(read(extra))).toHaveLength(1);
    },
  );
});
