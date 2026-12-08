import { DbService } from '@app/db';
import { Test } from '@nestjs/testing';
import { ConsolidationBoardReader } from '../services/consolidation-board.reader';
import { loadShipmentLines, loadSplitShares } from '../services/consolidation-shipment-reads';
import { InboundPipelineReader } from '../../inventory/stock-projection/services/inbound-pipeline.reader';
import { OutboundPreparationReader } from './outbound-preparation.reader';
import { loadWaitingQuantities, loadWarehouseStock } from './shortage-stock';

jest.mock('../services/consolidation-shipment-reads', () => ({
  ...jest.requireActual<typeof import('../services/consolidation-shipment-reads')>(
    '../services/consolidation-shipment-reads',
  ),
  loadShipmentLines: jest.fn(),
  loadSplitShares: jest.fn(async () => new Map()),
}));
// 셀메이트 상자 판정(#1412)은 통합 스펙이 본다 — 여기 select 순서 목에 쿼리를 끼우지 않는다
jest.mock('../services/sellmate-handed-over-shipments', () => ({
  loadSellmateShipmentIds: jest.fn(async () => new Set<string>()),
}));
// 새 보류 표시는 격리 DB 통합 스펙에서 확인한다
jest.mock('../stock-hold/held-shipments', () => ({
  loadHoldDetails: jest.fn(async () => new Map()),
}));
jest.mock('./short-pick-returns', () => ({
  ...jest.requireActual<typeof import('./short-pick-returns')>('./short-pick-returns'),
  loadShortPickReturns: jest.fn(async () => new Map()),
}));
// 정보 부족·출고불가 상자에 덧붙이는 조회는 needs-info·shortage-stock 스펙과 통합 스펙이 본다
jest.mock('./needs-info', () => ({
  ...jest.requireActual<typeof import('./needs-info')>('./needs-info'),
  loadNeedsInfoLines: jest.fn(
    async (_trx: unknown, shipmentIds: string[]) =>
      new Map(
        shipmentIds.map((id) => [
          id,
          [{ skuId: 'sku', skuName: '상품', skuCode: 'CODE', profileId: 'profile', profileName: '일반' }],
        ]),
      ),
  ),
}));
jest.mock('./shortage-stock', () => ({
  ...jest.requireActual<typeof import('./shortage-stock')>('./shortage-stock'),
  loadWarehouseStock: jest.fn(async () => new Map()),
  loadWaitingQuantities: jest.fn(async () => new Map()),
  readPipelineScope: jest.fn(async () => ({ incoming: false, elsewhere: false })),
}));
jest.mock('../../inventory/sku-catalog/services/sku-image-files', () => ({
  readSkuImageFileIds: jest.fn(async () => new Map([['sku-0', ['img-0', 'img-0b']]])),
}));
// 순위 변경으로 재고를 내준 기록은 통합 스펙이 본다
jest.mock('../allocation-tier/stock-given', () => ({
  loadStockGiven: jest.fn(async () => new Map()),
}));
jest.mock('./batch-returns', () => ({
  ...jest.requireActual<typeof import('./batch-returns')>('./batch-returns'),
  loadReturnedWorkItems: jest.fn(async () => new Map()),
  loadNeedsNewWaybill: jest.fn(async () => new Set<string>()),
}));

// 추가 발송·교환 줄 판정은 통합 스펙이 본다
jest.mock('./apart-shipments', () => ({
  loadApartShipments: jest.fn(async () => new Map()),
}));

jest.mock('./recall-returns', () => ({
  loadRecallReturns: jest.fn(async () => new Map()),
}));

function query(rows: unknown[]) {
  const result = Object.assign(Promise.resolve(rows), {
    from: () => result,
    where: () => result,
    innerJoin: () => result,
    orderBy: () => result,
    groupBy: () => result,
  });

  return result;
}

describe('OutboundPreparationReader consolidation reservations', () => {
  it.each([
    { peerQty: 0, expected: 'ready' },
    { peerQty: 1, expected: 'mergeable' },
  ])('classifies a reserved original with peer reservation $peerQty as $expected', async ({ peerQty, expected }) => {
    const recipientSnapshot = {
      recipientName: '테스트',
      phone: '01000000000',
      postalCode: '00000',
      roadAddress: '테스트 주소',
    };
    const select = jest
      .fn()
      .mockReturnValueOnce(query([{ count: 0 }]))
      .mockReturnValueOnce(query(['original', 'split'].map((id) => ({ id, status: 'draft', recipientSnapshot }))))
      .mockReturnValueOnce(
        query(['original', 'split'].map((id) => ({ id: `${id}-line`, shipmentId: id, qty: 1, name: `${id} 상품` }))),
      )
      .mockReturnValueOnce(
        query([
          { lineId: 'original-line', quantity: 1 },
          { lineId: 'split-line', quantity: peerQty },
        ]),
      )
      .mockReturnValueOnce(query([]))
      .mockReturnValueOnce(query([]));
    const db = { select };

    jest.mocked(loadShipmentLines).mockResolvedValue(
      ['original', 'split'].map((shipmentId) => ({
        shipmentId,
        qty: 1,
        skuProfileId: 'profile',
        skuId: 'sku',
        skuName: '상품',
        fulfillmentMode: 'in_house',
        skuStockType: 'stocked',
        salesOrderId: 'order',
        customerId: 'customer',
        customerName: null,
        customerPhone: null,
        displayOrderNo: 'order',
        channelOrderId: null,
        salesChannel: null,
        salesOrderCreatedAt: null,
      })),
    );

    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        {
          provide: ConsolidationBoardReader,
          useValue: {
            findBoard: async () => ({
              groups: [
                {
                  key: 'group-1',
                  recipientSnapshot: { recipientName: '테스트', phone: '01000000000', roadAddress: '테스트 주소' },
                  memoDiffers: false,
                  canMergeNow: false,
                  shipments: [
                    {
                      shipmentId: 'original',
                      status: 'draft',
                      salesOrderNos: ['A-1'],
                      batchId: null,
                      waybillTrackingNo: null,
                    },
                    {
                      shipmentId: 'split',
                      status: 'draft',
                      salesOrderNos: ['A-2'],
                      batchId: null,
                      waybillTrackingNo: '123',
                    },
                  ],
                },
              ],
            }),
          },
        },
      ],
    }).compile();

    const summary = await module.get(OutboundPreparationReader).summarize('warehouse');

    expect(
      summary.buckets.find((bucket) => bucket.bucket === expected)?.shipments.map((shipment) => shipment.shipmentId),
    ).toContain('original');
    expect(JSON.stringify(summary)).not.toContain('recipientSnapshot');

    if (expected === 'mergeable') {
      expect(
        summary.buckets
          .find((bucket) => bucket.bucket === 'mergeable')
          ?.shipments.find((shipment) => shipment.shipmentId === 'original')?.mergeGroup,
      ).toEqual({
        shipmentId: 'original',
        key: 'group-1',
        recipientName: '테스트',
        phone: '01000000000',
        roadAddress: '테스트 주소',
        shipmentCount: 2,
        memoDiffers: false,
        canMergeNow: false,
        blockers: [{ orderNos: ['A-2'], reason: 'waybill' }],
      });
    }
  });

  it('returns ordered and reserved quantities per item so a partial box shows what ships now', async () => {
    const recipientSnapshot = {
      recipientName: '테스트',
      phone: '01000000000',
      postalCode: '00000',
      roadAddress: '테스트 주소',
    };
    const select = jest
      .fn()
      .mockReturnValueOnce(query([{ count: 0 }]))
      .mockReturnValueOnce(query([{ id: 'box', status: 'draft', recipientSnapshot }]))
      .mockReturnValueOnce(
        query([
          { id: 'line-a', shipmentId: 'box', skuId: 'sku-0', qty: 5, name: '상품 A' },
          { id: 'line-b', shipmentId: 'box', skuId: 'sku-1', qty: 1, name: '상품 B' },
        ]),
      )
      .mockReturnValueOnce(
        query([
          { lineId: 'line-a', quantity: 2 },
          { lineId: 'line-b', quantity: 1 },
        ]),
      )
      .mockReturnValueOnce(query([]))
      .mockReturnValueOnce(query([]));
    const db = { select };

    jest.mocked(loadShipmentLines).mockResolvedValue(
      [5, 1].map((qty, index) => ({
        shipmentId: 'box',
        qty,
        skuProfileId: 'profile',
        skuId: `sku-${index}`,
        skuName: index === 0 ? '상품 A' : '상품 B',
        fulfillmentMode: 'in_house',
        skuStockType: 'stocked',
        salesOrderId: 'order',
        customerId: 'customer',
        customerName: null,
        customerPhone: null,
        displayOrderNo: 'order',
        channelOrderId: null,
        salesChannel: null,
        salesOrderCreatedAt: null,
      })),
    );

    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        { provide: ConsolidationBoardReader, useValue: { findBoard: async () => ({ groups: [] }) } },
      ],
    }).compile();

    jest
      .mocked(loadSplitShares)
      .mockResolvedValueOnce(
        new Map([['box', { boxQty: 6, orderQty: 9, boxNo: 1, boxCount: 2, reasonCode: null, reason: null }]]),
      );

    jest.mocked(loadWarehouseStock).mockResolvedValueOnce(new Map([['sku-0', { onHand: 4, reserved: 3 }]]));
    jest.mocked(loadWaitingQuantities).mockResolvedValueOnce(new Map([['sku-0', 8]]));

    const summary = await module.get(OutboundPreparationReader).summarize('warehouse');

    expect(jest.mocked(loadWarehouseStock).mock.calls.at(-1)?.[2]).toEqual(['sku-0']);
    expect(summary.buckets.find((bucket) => bucket.bucket === 'partial')?.shipments[0].split).toEqual({
      boxQty: 6,
      orderQty: 9,
      boxNo: 1,
      boxCount: 2,
      reasonCode: null,
      reason: null,
    });
    expect(summary.buckets.find((bucket) => bucket.bucket === 'partial')?.shipments[0].lines).toEqual([
      {
        name: '상품 A',
        qty: 5,
        reservedQty: 2,
        imageFileId: 'img-0',
        // 재고 4개 중 이 상자가 2개, 다른 상자가 1개를 잡았다
        stock: {
          skuId: 'sku-0',
          onHand: 4,
          reservedByOthers: 1,
          available: 1,
          waiting: 8,
          incoming: null,
          elsewhere: null,
        },
      },
      { name: '상품 B', qty: 1, reservedQty: 1, imageFileId: null },
    ]);
  });
  it('위탁 업체 상자에 화주를 달고, 화주 필터로 거르며, 화주별 개수는 거르기 전 전부를 센다', async () => {
    const recipientSnapshot = {
      recipientName: '테스트',
      phone: '01000000000',
      postalCode: '00000',
      roadAddress: '테스트 주소',
    };
    const ids = ['ours', 'vendor'];
    const mockSelects = () =>
      jest
        .fn()
        .mockReturnValueOnce(query([{ count: 0 }]))
        .mockReturnValueOnce(query(ids.map((id) => ({ id, status: 'draft', recipientSnapshot }))))
        .mockReturnValueOnce(query(ids.map((id) => ({ id: `${id}-line`, shipmentId: id, qty: 1, name: id }))))
        .mockReturnValueOnce(query(ids.map((id) => ({ lineId: `${id}-line`, quantity: 1 }))))
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([]));
    const db = { select: mockSelects() };

    jest.mocked(loadShipmentLines).mockResolvedValue(
      ids.map((shipmentId) => ({
        shipmentId,
        qty: 1,
        skuProfileId: 'profile',
        skuId: `sku-${shipmentId}`,
        skuName: shipmentId,
        fulfillmentMode: shipmentId === 'vendor' ? '3pl' : 'in_house',
        skuStockType: 'stocked',
        salesOrderId: `order-${shipmentId}`,
        customerId: null,
        customerName: null,
        customerPhone: null,
        displayOrderNo: shipmentId,
        channelOrderId: null,
        salesChannel: null,
        salesOrderCreatedAt: null,
        ownerId: shipmentId === 'vendor' ? 'h1' : null,
        ownerName: shipmentId === 'vendor' ? '업체' : null,
      })),
    );

    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        { provide: ConsolidationBoardReader, useValue: { findBoard: async () => ({ groups: [] }) } },
      ],
    }).compile();
    const reader = module.get(OutboundPreparationReader);
    const shipmentsOf = (summary: Awaited<ReturnType<typeof reader.summarize>>) =>
      summary.buckets.flatMap((bucket) => bucket.shipments);

    const all = await reader.summarize('warehouse');

    expect(shipmentsOf(all).map((s) => [s.shipmentId, s.owner])).toEqual([
      ['ours', null],
      ['vendor', { id: 'h1', name: '업체' }],
    ]);
    expect(all.holders).toEqual([
      { key: 'own', name: '자사', count: 1 },
      { key: 'h1', name: '업체', count: 1 },
    ]);

    db.select = mockSelects();
    const filtered = await reader.summarize('warehouse', { holders: ['h1'] });

    expect(shipmentsOf(filtered).map((s) => s.shipmentId)).toEqual(['vendor']);
    expect(filtered.buckets.reduce((total, bucket) => total + bucket.count, 0)).toBe(1);
    expect(filtered.holders).toEqual(all.holders);
  });

  it('거르는 주문일은 한국 날짜로 보고, 시작일보다 오래된 상자는 따로 세며, 판매처로 거른다', async () => {
    const recipientSnapshot = {
      recipientName: '테스트',
      phone: '01000000000',
      postalCode: '00000',
      roadAddress: '테스트 주소',
    };
    const boxes = [
      { id: 'old', channel: 'naver' as const, at: new Date('2026-08-01T15:00:00Z') },
      // UTC 로는 12월 7일이지만 한국 날짜로는 12월 8일
      { id: 'recent', channel: 'coupang' as const, at: new Date('2026-12-07T16:00:00Z') },
      { id: 'undated', channel: null, at: null },
    ];
    const mockSelects = () =>
      jest
        .fn()
        .mockReturnValueOnce(query([{ count: 0 }]))
        .mockReturnValueOnce(query(boxes.map(({ id }) => ({ id, status: 'draft', recipientSnapshot }))))
        .mockReturnValueOnce(query(boxes.map(({ id }) => ({ id: `${id}-line`, shipmentId: id, qty: 1, name: id }))))
        .mockReturnValueOnce(query(boxes.map(({ id }) => ({ lineId: `${id}-line`, quantity: 1 }))))
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([]));
    const db = { select: mockSelects() };

    jest.mocked(loadShipmentLines).mockResolvedValue(
      boxes.map(({ id, channel, at }) => ({
        shipmentId: id,
        qty: 1,
        skuProfileId: 'profile',
        skuId: `sku-${id}`,
        skuName: id,
        fulfillmentMode: 'in_house',
        skuStockType: 'stocked',
        salesOrderId: at ? `order-${id}` : null,
        customerId: null,
        customerName: null,
        customerPhone: null,
        displayOrderNo: id,
        channelOrderId: null,
        salesChannel: channel,
        salesOrderCreatedAt: at,
      })),
    );

    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        { provide: ConsolidationBoardReader, useValue: { findBoard: async () => ({ groups: [] }) } },
      ],
    }).compile();
    const reader = module.get(OutboundPreparationReader);
    const readyIds = (summary: Awaited<ReturnType<typeof reader.summarize>>) =>
      summary.buckets.find((bucket) => bucket.bucket === 'ready')?.shipments.map((s) => s.shipmentId);

    const inRange = await reader.summarize('warehouse', { orderedFrom: '2026-09-08', orderedTo: '2026-12-08' });

    expect(readyIds(inRange)).toEqual(['recent', 'undated']);
    expect(inRange.buckets.find((bucket) => bucket.bucket === 'ready')?.count).toBe(2);
    expect(inRange.beforeRangeCount).toBe(1);

    db.select = mockSelects();
    const onlyDay = await reader.summarize('warehouse', { orderedFrom: '2026-12-08', orderedTo: '2026-12-08' });

    expect(readyIds(onlyDay)).toEqual(['recent', 'undated']);

    db.select = mockSelects();
    const coupang = await reader.summarize('warehouse', { channels: ['coupang'] });

    expect(readyIds(coupang)).toEqual(['recent']);
    expect(coupang.beforeRangeCount).toBe(0);
  });

  it('pages beyond 200 within a bucket while preserving totals and stable order', async () => {
    const ids = Array.from({ length: 401 }, (_, index) => `s${index}`);
    const select = jest.fn();
    const db = { select };
    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        { provide: ConsolidationBoardReader, useValue: { findBoard: async () => ({ groups: [] }) } },
      ],
    }).compile();
    const reader = module.get(OutboundPreparationReader);
    jest.mocked(loadShipmentLines).mockResolvedValue([]);

    for (const offset of [0, 200, 400, 401]) {
      select
        .mockReturnValueOnce(query([{ count: 3 }]))
        .mockReturnValueOnce(
          query(
            ids.flatMap((id) => [
              { id: `resume-${id}`, status: 'planned', recipientSnapshot: {} },
              { id, status: 'draft', recipientSnapshot: {} },
            ]),
          ),
        )
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([]));

      const summary = await reader.summarize('warehouse', { bucket: 'unavailable', offset });
      const bucket = summary.buckets.find((entry) => entry.bucket === 'unavailable');

      expect(bucket).toMatchObject({ count: 401, singleCount: 0, multiCount: 401 });
      expect(bucket?.shipments.map((shipment) => shipment.shipmentId)).toEqual(ids.slice(offset, offset + 200));
      expect(
        summary.buckets
          .filter((entry) => entry.bucket !== 'unavailable')
          .every((entry) => entry.shipments.length === 0),
      ).toBe(true);
      expect(summary.buckets.find((entry) => entry.bucket === 'resume')?.count).toBe(401);
      expect(summary.awaitingMatchingCount).toBe(3);
    }
  });

  it('looks up many shop lines in chunks and marks only the box whose line is untrusted', async () => {
    const recipientSnapshot = {
      recipientName: '테스트',
      phone: '01000000000',
      postalCode: '00000',
      roadAddress: '테스트 주소',
    };
    const lineId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const untrustedId = '0000000a-0000-4000-8000-00000000000a';
    const links = [
      ...Array.from({ length: 5000 }, (_, index) => ({ shipmentId: 'box', salesOrderLineId: lineId(index) })),
      { shipmentId: 'other', salesOrderLineId: untrustedId },
      { shipmentId: 'other', salesOrderLineId: 'not-a-uuid' },
      { shipmentId: 'box', salesOrderLineId: untrustedId.toUpperCase() },
    ];
    const trusted = {
      salesChannel: 'naver',
      channelOrderItemId: 'item',
      channelProductId: 'product',
      exchangeReturnLineId: null,
      extraSendReason: null,
    };
    const select = jest
      .fn()
      .mockReturnValueOnce(query([{ count: 0 }]))
      .mockReturnValueOnce(query(['box', 'other'].map((id) => ({ id, status: 'draft', recipientSnapshot }))))
      .mockReturnValueOnce(
        query(['box', 'other'].map((id) => ({ id: `${id}-line`, shipmentId: id, qty: 1, name: '상품' }))),
      )
      .mockReturnValueOnce(query(['box', 'other'].map((id) => ({ lineId: `${id}-line`, quantity: 1 }))))
      .mockReturnValueOnce(query([]))
      .mockReturnValueOnce(query(links))
      .mockReturnValueOnce(query([{ id: lineId(0), ...trusted }]))
      .mockReturnValueOnce(query([{ id: untrustedId, ...trusted, channelOrderItemId: null }]));
    const db = { select };
    const module = await Test.createTestingModule({
      providers: [
        OutboundPreparationReader,
        { provide: InboundPipelineReader, useValue: { read: async () => [] } },
        { provide: DbService, useValue: { run: (fn: (tx: typeof db) => unknown) => fn(db) } },
        { provide: ConsolidationBoardReader, useValue: { findBoard: async () => ({ groups: [] }) } },
      ],
    }).compile();
    jest.mocked(loadShipmentLines).mockResolvedValue(
      ['box', 'other'].map((shipmentId) => ({
        shipmentId,
        qty: 1,
        skuProfileId: 'profile',
        skuId: 'sku',
        skuName: '상품',
        fulfillmentMode: 'in_house',
        skuStockType: 'stocked',
        salesOrderId: 'order',
        customerId: 'customer',
        customerName: null,
        customerPhone: null,
        displayOrderNo: shipmentId,
        channelOrderId: null,
        salesChannel: 'naver',
        salesOrderCreatedAt: null,
      })),
    );

    const summary = await module.get(OutboundPreparationReader).summarize('warehouse');
    const ids = (bucket: string) =>
      summary.buckets.find((entry) => entry.bucket === bucket)?.shipments.map((shipment) => shipment.shipmentId);

    expect(select).toHaveBeenCalledTimes(8);
    expect(ids('ready')).toEqual(['box']);
    expect(ids('needs_info')).toEqual(['other']);
  });
});
