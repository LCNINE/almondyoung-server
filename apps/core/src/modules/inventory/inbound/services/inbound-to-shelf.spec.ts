import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestError } from '@app/shared';
import { PutawayBatchRequestDto, SimpleInboundDto } from '../dto/simple-inbound.dto';
import { wmsTables } from '../../schema/inventory.schema';
import { rememberInboundShelf, rememberInboundShelves } from '../../core/services/usual-shelf';
import { PutawayInput, RecordArrivalInput } from '../kernel/inbound-receipt.kernel';
import { InboundService } from './inbound.service';

jest.mock('../../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../../core/services/usual-shelf'),
  rememberInboundShelf: jest.fn().mockResolvedValue(true),
  rememberInboundShelves: jest.fn().mockResolvedValue(new Set()),
}));

const WAREHOUSE = '11111111-1111-4111-8111-111111111111';
const SKU_A = '22222222-2222-4222-8222-222222222222';
const SKU_B = '33333333-3333-4333-8333-333333333333';
const SHELF = '44444444-4444-4444-8444-444444444444';
const ACTOR = 'abcdef55-5555-4555-8555-555555555555';
const journals: Record<string, unknown>[] = [];
const TX = {
  insert: (table: unknown) => ({
    values: (values: Record<string, unknown>) => {
      expect(table).toBe(wmsTables.stockJournals);
      journals.push(values);

      return { returning: () => Promise.resolve([{ id: `journal-${journals.length}` }]) };
    },
  }),
};
const RECEIVED = { receipt: { id: 'receipt' }, lines: [] };

function build() {
  const withIdempotency = jest.fn(
    (_endpoint: string, _key: string, _body: unknown, handler: (tx: unknown) => Promise<unknown>) => handler(TX),
  );
  const recordArrival = jest.fn<Promise<object>, [RecordArrivalInput, unknown]>().mockResolvedValue(RECEIVED);
  const putaway = jest
    .fn<Promise<object>, [PutawayInput, unknown]>()
    .mockResolvedValue({ skuId: SKU_A, warehouseId: WAREHOUSE, workLogId: 'log' });
  const putawayLines = jest
    .fn<Promise<object>, [PutawayInput[], unknown]>()
    .mockResolvedValue({ skuId: SKU_A, warehouseId: WAREHOUSE, workLogIds: ['log-1', 'log-2'] });
  const service = new InboundService(
    {} as never,
    { findById: jest.fn().mockResolvedValue({}) } as never,
    {} as never,
    { withIdempotency } as never,
    { recordArrival, putaway, putawayLines } as never,
  );

  return { service, withIdempotency, recordArrival, putaway, putawayLines };
}

const dtoOf = (items: SimpleInboundDto['items']): SimpleInboundDto => ({
  warehouseId: WAREHOUSE,
  items,
  idempotencyKey: 'k',
});

describe('SimpleInboundItemDto 선반', () => {
  const errorsOf = (item: Record<string, unknown>) =>
    validateSync(
      plainToInstance(SimpleInboundDto, {
        warehouseId: WAREHOUSE,
        items: [{ skuId: SKU_A, quantity: 1, ...item }],
        idempotencyKey: 'k',
      }),
    );

  it('선반 없이도, uuid 선반으로도 받는다', () => {
    expect(errorsOf({})).toHaveLength(0);
    expect(errorsOf({ locationId: SHELF, rememberAsUsual: true })).toHaveLength(0);
  });

  it('uuid 가 아닌 선반과 참거짓이 아닌 기억 여부를 거절한다', () => {
    expect(errorsOf({ locationId: 'Z-02-11' })).toHaveLength(1);
    expect(errorsOf({ locationId: SHELF, rememberAsUsual: 'yes' })).toHaveLength(1);
  });

  it('선반을 안 보낸 요청은 멱등 기록에 새 칸을 더하지 않는다', () => {
    const dto = plainToInstance(SimpleInboundDto, dtoOf([{ skuId: SKU_A, quantity: 1, memo: '메모' }]));

    expect(JSON.stringify(dto.items)).toBe(`[{"skuId":"${SKU_A}","quantity":1,"memo":"메모"}]`);
  });
});

describe.each([
  ['simpleInbound', 'inbound.simple'],
  ['simpleInboundFullscan', 'inbound.simple-fullscan'],
] as const)('InboundService.%s 선반 입고', (method, endpoint) => {
  beforeEach(() => jest.mocked(rememberInboundShelves).mockClear());

  it('선반 없는 줄은 커널에 locationId 키를 넘기지 않고 이벤트 키도 그대로다', async () => {
    const { service, recordArrival, withIdempotency } = build();
    const dto = dtoOf([{ skuId: SKU_A, quantity: 1 }]);

    await service[method](dto, undefined, 'actor');

    const { lines } = recordArrival.mock.calls[0][0];
    expect(lines[0]).not.toHaveProperty('locationId');
    expect(lines[0].eventKey).toBe(`${endpoint}:k:0`);
    expect(withIdempotency.mock.calls[0][2]).toBe(dto);
    expect(jest.mocked(rememberInboundShelves).mock.calls).toEqual([[TX, [], WAREHOUSE, 'actor']]);
  });

  it('줄마다 선반을 넘기고, 기억하라고 한 줄만 같은 트랜잭션에서 기억한다', async () => {
    const { service, recordArrival } = build();

    const result = await service[method](
      dtoOf([
        { skuId: SKU_B, quantity: 1, locationId: SHELF, rememberAsUsual: true },
        { skuId: SKU_A, quantity: 2, locationId: SHELF },
        { skuId: SKU_A, quantity: 3, rememberAsUsual: true },
      ]),
      undefined,
      'actor',
    );

    const { lines } = recordArrival.mock.calls[0][0];
    expect(lines.map((line) => line.locationId)).toEqual([SHELF, SHELF, undefined]);
    expect(jest.mocked(rememberInboundShelves).mock.calls).toEqual([
      [TX, [{ skuId: SKU_B, locationId: SHELF }], WAREHOUSE, 'actor'],
    ]);
    expect(result).toBe(RECEIVED);
  });
});

const LINE_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const LINE_B = 'bbbbbbbb-1111-4111-8111-111111111111';

describe('PutawayBatchRequestDto', () => {
  const errorsOf = (extra: Record<string, unknown>) =>
    validateSync(
      plainToInstance(PutawayBatchRequestDto, {
        lines: [{ lineId: LINE_A, quantity: 1 }],
        toLocationId: SHELF,
        idempotencyKey: 'k',
        ...extra,
      }),
    );
  const linesOf = (length: number) => Array.from({ length }, () => ({ lineId: LINE_A, quantity: 1 }));

  it('1~200줄을 받는다', () => {
    expect(errorsOf({})).toHaveLength(0);
    expect(errorsOf({ lines: linesOf(200), shelfInput: 'scan', rememberAsUsual: true })).toHaveLength(0);
  });

  it.each([
    ['빈 목록', { lines: [] }],
    ['201줄', { lines: linesOf(201) }],
    ['0개', { lines: [{ lineId: LINE_A, quantity: 0 }] }],
    ['소수', { lines: [{ lineId: LINE_A, quantity: 1.5 }] }],
    ['uuid 가 아닌 줄', { lines: [{ lineId: 'line', quantity: 1 }] }],
    ['객체가 아닌 줄', { lines: [null] }],
    ['uuid 가 아닌 선반', { toLocationId: 'Z-02-09' }],
    ['모르는 입력 방식', { shelfInput: 'guess' }],
    ['멱등 키 없음', { idempotencyKey: undefined }],
  ])('%s은 거절한다', (_label, extra) => {
    expect(errorsOf(extra)).toHaveLength(1);
  });
});

describe('InboundService 적치', () => {
  const batch = (extra: Partial<PutawayBatchRequestDto> = {}): PutawayBatchRequestDto => ({
    lines: [
      { lineId: LINE_B.toUpperCase(), quantity: 2 },
      { lineId: LINE_A, quantity: 1 },
    ],
    toLocationId: SHELF.toUpperCase(),
    idempotencyKey: 'k',
    ...extra,
  });

  beforeEach(() => {
    jest.mocked(rememberInboundShelf).mockClear();
    journals.length = 0;
  });

  it('한 줄 적치는 기존 이벤트 키와 응답 그대로이고, 가져온 선반을 덮지 않는 규칙으로 기억한다', async () => {
    const { service, putaway, withIdempotency } = build();
    const dto = { lineId: LINE_A, toLocationId: SHELF, quantity: 1, rememberAsUsual: true, idempotencyKey: 'k' };

    const result = await service.putawayFromOrigin(dto, undefined, 'actor');

    expect(withIdempotency.mock.calls[0].slice(0, 3)).toEqual(['inbound.putaway', 'k', dto]);
    expect(putaway.mock.calls[0][0].eventKey).toBe('inbound.putaway:k');
    expect(jest.mocked(rememberInboundShelf).mock.calls).toEqual([[TX, SKU_A, SHELF, WAREHOUSE, 'actor']]);
    expect(result).toEqual({ success: true, usualShelfSet: true, workLogId: 'log' });
  });

  it('묶음 적치는 줄마다 다른 이벤트 키로 한 번에 넘기고 한 번만 기억한다', async () => {
    const { service, putawayLines, withIdempotency } = build();
    const dto = batch({ rememberAsUsual: true, shelfInput: 'scan' });

    const result = await service.putawayBatchFromOrigin(dto, undefined, 'actor');

    expect(withIdempotency.mock.calls[0].slice(0, 3)).toEqual(['inbound.putaway_batch', 'k', dto]);
    expect(putawayLines.mock.calls).toEqual([
      [
        [
          {
            receiptLineId: LINE_B,
            toLocationId: SHELF,
            quantity: 2,
            shelfInput: 'scan',
            eventKey: 'inbound.putaway_batch:k:0',
            journalId: 'journal-1',
          },
          {
            receiptLineId: LINE_A,
            toLocationId: SHELF,
            quantity: 1,
            shelfInput: 'scan',
            eventKey: 'inbound.putaway_batch:k:1',
            journalId: 'journal-1',
          },
        ],
        TX,
      ],
    ]);
    expect(jest.mocked(rememberInboundShelf).mock.calls).toEqual([[TX, SKU_A, SHELF, WAREHOUSE, 'actor']]);
    expect(result).toEqual({ success: true, usualShelfSet: true, workLogIds: ['log-1', 'log-2'] });
  });

  it.each([
    ['uuid 인 작업자', ACTOR, ACTOR],
    ['uuid 가 아닌 작업자', 'service-account', null],
    ['작업자를 모르는 옛 요청', undefined, null],
  ])('%s: 한 줄이든 묶음이든 요청마다 저널 하나를 만들어 모든 줄에 넘긴다', async (_label, actorId, recorded) => {
    const { service, putaway, putawayLines } = build();

    await service.putawayFromOrigin(
      { lineId: LINE_A, toLocationId: SHELF, quantity: 1, idempotencyKey: 'k' },
      undefined,
      actorId,
    );
    await service.putawayBatchFromOrigin(batch(), undefined, actorId);

    expect(journals).toEqual([
      { sourceType: 'putaway', actorId: recorded },
      { sourceType: 'putaway', actorId: recorded },
    ]);
    expect(putaway.mock.calls[0][0].journalId).toBe('journal-1');
    expect(putawayLines.mock.calls[0][0].map((line) => line.journalId)).toEqual(['journal-2', 'journal-2']);
  });

  it('저장된 응답을 돌려주는 재시도는 저널을 만들지 않는다', async () => {
    const { service, withIdempotency } = build();
    withIdempotency.mockResolvedValue({ success: true });

    await service.putawayFromOrigin({ lineId: LINE_A, toLocationId: SHELF, quantity: 1, idempotencyKey: 'k' });
    await service.putawayBatchFromOrigin(batch());

    expect(journals).toEqual([]);
  });

  it('가장 긴 멱등 키와 200줄에서도 이벤트 키가 원장 칸(128자)에 들어간다', async () => {
    const { service, putawayLines } = build();
    const lines = Array.from({ length: 200 }, (_, i) => ({
      lineId: `aaaaaaaa-1111-4111-8111-${String(i).padStart(12, '0')}`,
      quantity: 1,
    }));

    await service.putawayBatchFromOrigin(
      batch({ lines, idempotencyKey: 'k'.repeat(90), contractVersion: 2 }),
      undefined,
      'actor',
    );

    const keys = putawayLines.mock.calls[0][0].map((line) => line.eventKey);
    expect(new Set(keys).size).toBe(200);
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThanOrEqual(128);
  });

  it('기억하라고 하지 않으면 기억하지 않는다', async () => {
    const { service } = build();

    expect(await service.putawayBatchFromOrigin(batch())).toMatchObject({ usualShelfSet: false });
    expect(rememberInboundShelf).not.toHaveBeenCalled();
  });

  it('같은 줄이 두 번 오면 아무것도 하지 않고 400', async () => {
    const { service, withIdempotency } = build();
    const lines = [
      { lineId: LINE_A, quantity: 1 },
      { lineId: LINE_A.toUpperCase(), quantity: 1 },
    ];

    await expect(service.putawayBatchFromOrigin(batch({ lines }))).rejects.toBeInstanceOf(BadRequestError);
    expect(withIdempotency).not.toHaveBeenCalled();
  });

  it('옮길 상품이 없으면 함께 잠글 것을 넘기지 않고 응답에도 싣지 않는다', async () => {
    const { service, putawayLines } = build();

    const result = await service.putawayBatchFromOrigin(batch({ displaced: [] }));

    expect(putawayLines.mock.calls[0]).toHaveLength(2);
    expect(result).not.toHaveProperty('displaced');
  });

  it.each([
    ['같은 상품을 두 번', [SKU_B, SKU_B.toUpperCase()].map((skuId) => ({ skuId, toLocationId: LINE_A, quantity: 1 }))],
    ['두 상품을 한 선반으로', [SKU_A, SKU_B].map((skuId) => ({ skuId, toLocationId: LINE_A, quantity: 1 }))],
    ['지금 선반으로', [{ skuId: SKU_B, toLocationId: SHELF, quantity: 1 }]],
  ])('%s 옮기려 하면 아무것도 하지 않고 400', async (_label, displaced) => {
    const { service, withIdempotency } = build();

    await expect(service.putawayBatchFromOrigin(batch({ displaced }))).rejects.toBeInstanceOf(BadRequestError);
    expect(withIdempotency).not.toHaveBeenCalled();
  });
});
