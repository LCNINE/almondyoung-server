import { buildQuery } from './build-query';
import type { OrderHistoryFilter } from '../contexts/filter.context';

const base: OrderHistoryFilter = {
  type: 'pending',
  excludeTerminal: true,
  refundIssueOnly: false,
  directAwaitingInvoice: true,
  channels: [],
  quickDate: 'today',
  dateFrom: '2026-09-10',
  dateTo: '2026-09-10',
  keywordType: '통합검색',
  sort: 'newest',
};

describe('buildQuery — 주문내역 조회 조건', () => {
  it('판매처를 선택하지 않으면 채널 필터를 보내지 않는다', () => {
    expect(buildQuery(base, 0).channels).toBeUndefined();
  });

  it('여러 판매처를 함께 보낸다', () => {
    expect(
      buildQuery({ ...base, channels: ['naver', 'coupang'] }, 0).channels
    ).toEqual(['naver', 'coupang']);
  });

  it('판매처는 기간과 함께, 입력 차수는 기간 없이 보낸다', () => {
    expect(buildQuery({ ...base, manualVendorId: 'v' }, 0)).toMatchObject({
      manualVendorId: 'v',
      startDate: '2026-09-10',
    });

    const byBatch = buildQuery({ ...base, manualInputBatchId: 'b' }, 0);
    expect(byBatch.manualInputBatchId).toBe('b');
    expect(byBatch.startDate).toBeUndefined();
    expect(byBatch.endDate).toBeUndefined();
  });

  it('송장 출력 조건은 그 화면의 검색 조건을 보내고 이 화면의 기간·구분은 걸지 않는다', () => {
    const q = buildQuery(
      {
        ...base,
        type: 'all',
        channels: ['naver'],
        preparation: {
          warehouseId: 'w',
          row: 'ready',
          count: 3,
          orderedFrom: '2026-09-01',
          orderedTo: '2026-09-10',
          channels: ['coupang'],
          holders: [],
          kind: 'apart',
        },
      },
      0
    );

    expect(q).toMatchObject({
      channels: ['naver'],
      preparationWarehouseId: 'w',
      preparationRow: 'ready',
      preparationOrderedFrom: '2026-09-01',
      preparationOrderedTo: '2026-09-10',
      preparationChannels: ['coupang'],
      preparationKind: 'apart',
    });
    expect(q.preparationHolders).toBeUndefined();
    expect(q.startDate).toBeUndefined();
    expect(q.endDate).toBeUndefined();
    expect(q.typeGroup).toBeUndefined();
    expect(q.excludeTerminal).toBeUndefined();
  });

  it('송장 출력 조건은 고른 상자를 보내고 정렬은 보내지 않는다', () => {
    const preparation = {
      warehouseId: 'w',
      row: 'partial' as const,
      channels: [],
      holders: [],
      shipmentIds: ['s1', 's2'],
    };
    const q = buildQuery({ ...base, sort: 'oldest', preparation }, 0);

    expect(q.preparationShipmentIds).toEqual(['s1', 's2']);
    expect(q.sort).toBeUndefined();
    expect(buildQuery({ ...base, sort: 'oldest' }, 0).sort).toBe('oldest');
  });

  it('주문번호 검색은 기간·구분·취소제외를 걸지 않는다', () => {
    const q = buildQuery(
      { ...base, keywordType: '주문번호', keyword: '20260910-3900' },
      0
    );
    expect(q.startDate).toBeUndefined();
    expect(q.endDate).toBeUndefined();
    expect(q.typeGroup).toBeUndefined();
    expect(q.excludeTerminal).toBeUndefined();
    expect(q.keyword).toBe('20260910-3900');
    expect(q.keywordType).toBe('orderNo');
  });

  it('주문번호 유형만 골라 두고 검색어가 비면 평소 조건 그대로다', () => {
    const q = buildQuery(
      { ...base, keywordType: '주문번호', keyword: '   ' },
      0
    );
    expect(q.startDate).toBe('2026-09-10');
    expect(q.typeGroup).toBe('pending');
    expect(q.keyword).toBeUndefined();
  });

  it('다른 키워드 유형은 종전대로 기간·구분을 유지한다', () => {
    const q = buildQuery(
      { ...base, keywordType: '수령자', keyword: '홍길동' },
      0
    );
    expect(q.startDate).toBe('2026-09-10');
    expect(q.endDate).toBe('2026-09-10');
    expect(q.typeGroup).toBe('pending');
    expect(q.keywordType).toBe('receiver');
  });

  it('취소/타임아웃 제외는 구분이 전체일 때만 보낸다 (기존 동작)', () => {
    expect(buildQuery({ ...base, type: 'all' }, 0).excludeTerminal).toBe(true);
    expect(
      buildQuery({ ...base, type: 'pending' }, 0).excludeTerminal
    ).toBeUndefined();
  });

  it('환불이슈 모드는 구분·취소제외를 무시한다 (기존 동작)', () => {
    const q = buildQuery({ ...base, type: 'all', refundIssueOnly: true }, 0);
    expect(q.refundIssueOnly).toBe(true);
    expect(q.typeGroup).toBeUndefined();
    expect(q.excludeTerminal).toBeUndefined();
    // 환불이슈 모드는 기간으로 좁혀 보는 화면이라 기간은 그대로 둔다.
    expect(q.startDate).toBe('2026-09-10');
  });

  it('환불이슈 모드가 켜져 있으면 주문번호 검색이라도 기간을 풀지 않는다', () => {
    const q = buildQuery(
      {
        ...base,
        refundIssueOnly: true,
        keywordType: '주문번호',
        keyword: '3900',
      },
      0
    );
    expect(q.startDate).toBe('2026-09-10');
  });

  it('페이지네이션은 종전 그대로', () => {
    expect(buildQuery(base, 2)).toMatchObject({ limit: 50, offset: 100 });
  });

  it('직배송 송장 미입력만은 기간 없이 보내고, 끄면 기간과 함께 직배송 전체를 보낸다', () => {
    const awaiting = buildQuery({ ...base, type: 'direct' }, 0);
    expect(awaiting).toMatchObject({ typeGroup: 'direct', directAwaitingInvoice: true });
    expect(awaiting.startDate).toBeUndefined();

    const all = buildQuery({ ...base, type: 'direct', directAwaitingInvoice: false }, 0);
    expect(all.directAwaitingInvoice).toBeUndefined();
    expect(all.startDate).toBe('2026-09-10');
  });

  it('다른 구분에선 송장 미입력만을 보내지 않는다', () => {
    const q = buildQuery(base, 0);
    expect(q.directAwaitingInvoice).toBeUndefined();
    expect(q.startDate).toBe('2026-09-10');
  });
});
