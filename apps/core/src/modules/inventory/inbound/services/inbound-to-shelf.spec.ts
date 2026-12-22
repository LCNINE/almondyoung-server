import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SimpleInboundDto } from '../dto/simple-inbound.dto';
import { rememberInboundShelf } from '../../core/services/usual-shelf';
import { InboundService } from './inbound.service';

jest.mock('../../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../../core/services/usual-shelf'),
  rememberInboundShelf: jest.fn().mockResolvedValue(true),
}));

const WAREHOUSE = '11111111-1111-4111-8111-111111111111';
const SKU_A = '22222222-2222-4222-8222-222222222222';
const SKU_B = '33333333-3333-4333-8333-333333333333';
const SHELF = '44444444-4444-4444-8444-444444444444';
const TX = { tx: true };
const RECEIVED = { receipt: { id: 'receipt' }, lines: [] };

function build() {
  const withIdempotency = jest.fn(
    (_endpoint: string, _key: string, _body: unknown, handler: (tx: unknown) => Promise<unknown>) => handler(TX),
  );
  const recordArrival = jest.fn().mockResolvedValue(RECEIVED);
  const service = new InboundService(
    {} as never,
    { findById: jest.fn().mockResolvedValue({}) } as never,
    {} as never,
    { withIdempotency } as never,
    { recordArrival } as never,
  );

  return { service, withIdempotency, recordArrival };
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
  beforeEach(() => jest.mocked(rememberInboundShelf).mockClear());

  it('선반 없는 줄은 커널에 locationId 키를 넘기지 않고 이벤트 키도 그대로다', async () => {
    const { service, recordArrival, withIdempotency } = build();
    const dto = dtoOf([{ skuId: SKU_A, quantity: 1 }]);

    await service[method](dto);

    const { lines } = recordArrival.mock.calls[0][0];
    expect(lines[0]).not.toHaveProperty('locationId');
    expect(lines[0].eventKey).toBe(`${endpoint}:k:0`);
    expect(withIdempotency.mock.calls[0][2]).toBe(dto);
    expect(rememberInboundShelf).not.toHaveBeenCalled();
  });

  it('줄마다 선반을 넘기고, 기억하라고 한 줄만 같은 트랜잭션에서 기억한다', async () => {
    const { service, recordArrival } = build();

    const result = await service[method](
      dtoOf([
        { skuId: SKU_B, quantity: 1, locationId: SHELF, rememberAsUsual: true },
        { skuId: SKU_A, quantity: 2, locationId: SHELF },
        { skuId: SKU_A, quantity: 3, rememberAsUsual: true },
      ]),
    );

    const { lines } = recordArrival.mock.calls[0][0];
    expect(lines.map((line: { locationId?: string }) => line.locationId)).toEqual([SHELF, SHELF, undefined]);
    expect(jest.mocked(rememberInboundShelf).mock.calls).toEqual([[TX, SKU_B, SHELF, WAREHOUSE]]);
    expect(result).toBe(RECEIVED);
  });
});
