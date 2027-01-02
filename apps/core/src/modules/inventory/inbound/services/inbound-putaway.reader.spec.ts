import { DbService } from '@app/db';
import { Test } from '@nestjs/testing';
import { resolveUsualShelves } from '../../core/services/usual-shelf';
import { InboundPutawayReader, withSkuFacts } from './inbound-putaway.reader';

jest.mock('../../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../../core/services/usual-shelf'),
  resolveUsualShelves: jest.fn(),
}));
jest.mock('../../sku-catalog/services/sku-image-files', () => ({
  readSkuImageFileIds: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../../sku-catalog/services/sku-primary-barcode', () => ({
  readPrimaryBarcodes: jest.fn().mockResolvedValue(new Map()),
}));

const base = {
  source: 'direct' as const,
  receiptId: 'r-1',
  receivedQty: 30,
  canPutaway: true,
  putawayBlockReason: null,
  productName: '무선마우스',
  skuName: '무선마우스 블랙',
  skuCode: 'MOUSE-BK-01',
  pendingQty: 20,
  originLocationId: 'loc-origin',
  originLocationCode: 'zone-inbound-default',
  receivedAt: '2026-07-26T00:14:00.000Z',
};

describe('withSkuFacts', () => {
  it('줄마다 그 SKU 의 사진과 이 창고 평소 선반 코드를 붙인다', () => {
    const items = withSkuFacts(
      [
        { ...base, lineId: 'l-1', skuId: 's-1' },
        { ...base, lineId: 'l-2', skuId: 's-1' },
        { ...base, lineId: 'l-3', skuId: 's-2' },
      ],
      new Map([
        ['s-1', ['f-primary', 'f-2']],
        ['s-2', []],
      ]),
      new Map([
        ['s-1', { id: 'loc-a', code: 'A-01-01', canRemember: false }],
        ['s-2', { id: null, code: '옛 창고', canRemember: true }],
      ]),
      new Map([['s-1', '8801234567890']]),
    );

    expect(
      items.map(({ lineId, imageFileIds, usualLocationCode }) => ({ lineId, imageFileIds, usualLocationCode })),
    ).toEqual([
      { lineId: 'l-1', imageFileIds: ['f-primary', 'f-2'], usualLocationCode: 'A-01-01' },
      { lineId: 'l-2', imageFileIds: ['f-primary', 'f-2'], usualLocationCode: 'A-01-01' },
      { lineId: 'l-3', imageFileIds: [], usualLocationCode: null },
    ]);
    expect(items[0]).toMatchObject({ ...base, skuId: 's-1', barcode: '8801234567890', canRememberUsual: false });
    expect(items[2]).toMatchObject({ barcode: null, canRememberUsual: true });
  });

  it('사진·평소 선반 조회에 없는 SKU 는 빈 사진과 평소 선반 없음으로 둔다', () => {
    const [item] = withSkuFacts([{ ...base, lineId: 'l-9', skuId: 's-9' }], new Map(), new Map(), new Map());

    expect(item.imageFileIds).toEqual([]);
    expect(item.usualLocationCode).toBeNull();
    expect(item.canRememberUsual).toBe(false);
    expect(item.barcode).toBeNull();
  });
});

describe('InboundPutawayReader.listPending', () => {
  it('줄마다 입고 회차와 입고 라인 수량을 싣는다', async () => {
    jest.mocked(resolveUsualShelves).mockResolvedValue(new Map());
    const trx = {
      execute: jest.fn().mockResolvedValue([
        {
          lineId: 'l-1',
          receiptId: 'r-1',
          skuId: 's-1',
          quantity: 50,
          pendingQty: 12,
          receivedAt: '2026-12-22T00:00:00.000Z',
        },
      ]),
    };
    const module = await Test.createTestingModule({
      providers: [
        InboundPutawayReader,
        { provide: DbService, useValue: { run: (fn: (tx: unknown) => unknown) => fn(trx) } },
      ],
    }).compile();

    const { items } = await module.get(InboundPutawayReader).listPending({ warehouseId: 'warehouse' });

    expect(items[0]).toMatchObject({ receiptId: 'r-1', receivedQty: 50, pendingQty: 12 });
  });

  it('상품 묶음 이름을 싣고 묶음이 없으면 SKU 이름을 쓰며, 입고 창과 같은 판정으로 정해진 선반을 붙인다', async () => {
    jest
      .mocked(resolveUsualShelves)
      .mockResolvedValue(new Map([['s-1', { id: 'shelf', code: 'Z-02-09', canRemember: false }]]));
    const facts = { skuName: '블랙', receivedAt: '2026-12-22T00:00:00.000Z', pendingQty: 3 };
    const trx = {
      execute: jest.fn().mockResolvedValue([
        { ...facts, lineId: 'l-1', skuId: 's-1', groupName: '무선마우스' },
        { ...facts, lineId: 'l-2', skuId: 's-2', groupName: null },
      ]),
    };
    const reader = new InboundPutawayReader({ run: (fn: (tx: unknown) => unknown) => fn(trx) } as never);

    const { items } = await reader.listPending({ warehouseId: 'warehouse' });

    expect(items.map((item) => [item.productName, item.usualLocationCode])).toEqual([
      ['무선마우스', 'Z-02-09'],
      ['블랙', null],
    ]);
    expect(resolveUsualShelves).toHaveBeenCalledWith(trx, ['s-1', 's-2'], 'warehouse');
  });
});
