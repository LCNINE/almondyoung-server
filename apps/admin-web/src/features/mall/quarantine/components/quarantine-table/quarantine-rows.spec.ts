import type { OrderCollectionFailureDto } from '@/lib/api/domains/channel/order-collection-failures.client';
import { effectiveReasons, toLineRows } from './quarantine-rows';

function failure(
  id: string,
  lines: OrderCollectionFailureDto['affectedLines']
): OrderCollectionFailureDto {
  return {
    id,
    channel: 'naver',
    externalOrderId: `order-${id}`,
    reason: 'channel_product_identification_failed',
    status: 'quarantined',
    affectedLineIds: [],
    affectedLines: lines,
    rawOrder: {},
    sourceUpdatedAt: '2026-12-14T00:00:00.000Z',
    replayedAt: null,
    replayedWmsOrderId: null,
    errorMessage: null,
    createdAt: '2026-12-13T15:30:00.000Z',
    updatedAt: '2026-12-13T15:30:00.000Z',
  };
}

describe('effectiveReasons', () => {
  it('하위 탭이 사유를 묶고, 검색 사유는 그 안에서만 고른다', () => {
    expect(effectiveReasons('cs')).toEqual([
      'collected_order_modification_not_accepted',
    ]);
    expect(
      effectiveReasons('need', 'order_collection_processing_failed')
    ).toEqual(['order_collection_processing_failed']);
    expect(
      effectiveReasons('cs', 'order_collection_processing_failed')
    ).toEqual([]);
    expect(effectiveReasons('all')).toHaveLength(3);
  });
});

describe('toLineRows', () => {
  it('주문 하나의 라인마다 한 줄, 첫 줄만 주문 칸을 차지한다', () => {
    const rows = toLineRows([
      failure('a', [
        {
          lineId: '1',
          cause: 'listing_not_found',
          productName: '탑코트',
          quantity: 2,
        },
        { lineId: '2', cause: 'listing_inactive' },
      ]),
      failure('b', null),
    ]);

    expect(
      rows.map((r) => [r.failure.id, r.line?.lineId ?? null, r.span])
    ).toEqual([
      ['a', '1', 2],
      ['a', '2', 0],
      ['b', null, 1],
    ]);
    expect(rows[0].collectedOn).toBe('2026-12-14');
  });
});
