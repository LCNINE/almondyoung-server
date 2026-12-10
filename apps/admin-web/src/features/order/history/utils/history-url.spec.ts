import {
  defaultHistoryFilter,
  historyParams,
  historyStateFromParams,
} from './history-url';

const TODAY = '2026-03-10';
const read = (query: string, isDemo = false) =>
  historyStateFromParams(new URLSearchParams(query), TODAY, isDemo);

describe('주문내역 주소', () => {
  it('주소가 비면 오늘·주문 미확정으로 연다', () => {
    expect(read('')).toEqual({ filter: defaultHistoryFilter(TODAY), page: 0 });
  });

  it('남긴 조건과 쪽을 그대로 되살린다', () => {
    const filter = {
      ...defaultHistoryFilter(TODAY),
      type: 'all' as const,
      excludeTerminal: false,
      channels: ['naver', 'coupang'],
      quickDate: 'week' as const,
      dateFrom: '2026-03-04',
      dateTo: '2026-03-10',
      keywordType: '주문번호' as const,
      keyword: 'A-1',
    };

    const query = historyParams(filter, 2).toString();

    expect(read(query)).toEqual({ filter, page: 2 });
  });

  it.each(['통합검색', '수령자', '연락처', '상품명'] as const)(
    '%s 검색어는 주소에 남기거나 옛 주소에서 복원하지 않는다',
    (keywordType) => {
      const filter = {
        ...defaultHistoryFilter(TODAY),
        keywordType,
        keyword: '비공개 검색어',
      };
      const params = historyParams(filter, 2);

      expect(params.has('q')).toBe(false);
      expect(params.get('kt')).toBe(
        keywordType === '통합검색' ? null : keywordType
      );
      expect(read(params.toString())).toMatchObject({
        filter: { keywordType, keyword: undefined },
        page: 2,
      });
      expect(
        read(`kt=${encodeURIComponent(keywordType)}&q=old-value`).filter.keyword
      ).toBeUndefined();
    }
  );

  it('직배송 송장 미입력만을 끈 조건도 되살린다', () => {
    const filter = {
      ...defaultHistoryFilter(TODAY),
      type: 'direct' as const,
      directAwaitingInvoice: false,
    };

    expect(read(historyParams(filter, 0).toString()).filter).toEqual(filter);
    expect(read('type=direct').filter.directAwaitingInvoice).toBe(true);
  });

  it('기존 단일 판매처 링크도 복원하고 새 파라미터로 저장한다', () => {
    const { filter } = read('channel=naver&cat=외부채널');
    const params = historyParams(filter, 0);

    expect(filter.channels).toEqual(['naver']);
    expect(params.get('channels')).toBe('naver');
    expect(params.has('channel')).toBe(false);
    expect(params.has('cat')).toBe(false);
  });

  it('판매처와 입력 차수 조건을 되살리고 id 모양이 아니면 버린다', () => {
    const vendor = '11111111-1111-4111-8111-111111111111';
    const batch = '22222222-2222-4222-8222-222222222222';
    const { filter } = read(
      `manualVendorId=${vendor}&manualInputBatchId=${batch}`
    );
    const params = historyParams(filter, 0);

    expect(filter).toMatchObject({
      manualVendorId: vendor,
      manualInputBatchId: batch,
    });
    expect(params.get('manualVendorId')).toBe(vendor);
    expect(params.get('manualInputBatchId')).toBe(batch);
    expect(read('manualVendorId=abc').filter.manualVendorId).toBeUndefined();
  });

  it('송장 출력 조건을 되살리고, 창고 id·줄이 틀리면 버린다', () => {
    const warehouse = '33333333-3333-4333-8333-333333333333';
    const query = `boxWarehouse=${warehouse}&boxRow=all&boxCount=12&boxFrom=2026-03-01&boxTo=2026-03-10&boxChannels=naver,coupang&boxHolders=own&boxKind=general`;
    const { filter } = read(query);

    expect(filter.preparation).toEqual({
      warehouseId: warehouse,
      row: 'all',
      count: 12,
      orderedFrom: '2026-03-01',
      orderedTo: '2026-03-10',
      channels: ['naver', 'coupang'],
      holders: ['own'],
      kind: 'general',
    });
    expect(
      read(historyParams(filter, 0).toString()).filter.preparation
    ).toEqual(filter.preparation);
    expect(
      read('boxWarehouse=abc&boxRow=ready').filter.preparation
    ).toBeUndefined();
    expect(
      read(
        `boxWarehouse=${warehouse}&boxRow=ready&boxFrom=2026-13-01&boxTo=2026-02-30`
      ).filter.preparation
    ).toMatchObject({ orderedFrom: undefined, orderedTo: undefined });
    expect(
      read(`boxWarehouse=${warehouse}&boxRow=shipped`).filter.preparation
    ).toBeUndefined();
    const box1 = '44444444-4444-4444-8444-444444444444';
    const box2 = '55555555-5555-4555-8555-555555555555';
    const chosen = read(
      `boxWarehouse=${warehouse}&boxRow=partial&boxCount=2&boxShipments=${box1},nope,11111111-1111-0111-1111-111111111111,${box2}`
    ).filter;

    expect(chosen.preparation).toMatchObject({
      row: 'partial',
      count: 2,
      shipmentIds: [box1, box2],
    });
    expect(historyParams(chosen, 0).get('boxShipments')).toBe(
      `${box1},${box2}`
    );
    expect(
      read(historyParams(chosen, 0).toString()).filter.preparation
    ).toEqual(chosen.preparation);
    expect(
      read(`boxWarehouse=${warehouse}&boxRow=ready&boxShipments=nope`).filter
        .preparation
    ).not.toHaveProperty('shipmentIds');
    expect(
      read(`boxWarehouse=${warehouse}&boxRow=held&boxCount=x`).filter
        .preparation
    ).toMatchObject({
      row: 'held',
      count: undefined,
      channels: [],
      holders: [],
    });
  });

  it('쉼표 사이 공백과 빈 값은 버리고 새 파라미터를 우선한다', () => {
    expect(
      read('channels= naver, ,coupang, &channel=medusa').filter.channels
    ).toEqual(['naver', 'coupang']);
    expect(read('channels=&channel=medusa').filter.channels).toEqual([]);
  });

  it('기본값은 주소에 적지 않는다', () => {
    expect(historyParams(defaultHistoryFilter(TODAY), 0).toString()).toBe(
      'range=today&from=2026-03-10&to=2026-03-10'
    );
  });

  it('공유받은 날이 달라 빠른 선택의 기간과 어긋나면 그 기간을 임의기간으로 연다', () => {
    const { filter } = read('range=today&from=2026-03-02&to=2026-03-02');

    expect(filter).toMatchObject({
      quickDate: 'custom',
      dateFrom: '2026-03-02',
      dateTo: '2026-03-02',
    });
  });

  it('지목한 주문번호(?orderNo=)는 그 주문번호 검색으로 연다', () => {
    expect(read('orderNo=%20A-1%20&type=all&page=3')).toEqual({
      filter: {
        ...defaultHistoryFilter(TODAY),
        keywordType: '주문번호',
        keyword: 'A-1',
      },
      page: 0,
    });
  });

  it('모르는 값은 기본값으로 둔다', () => {
    const { filter, page } = read(
      'type=nope&kt=nope&from=03-02&to=x&page=-1&range=nope'
    );

    expect(filter).toEqual(defaultHistoryFilter(TODAY));
    expect(page).toBe(0);
  });
});
