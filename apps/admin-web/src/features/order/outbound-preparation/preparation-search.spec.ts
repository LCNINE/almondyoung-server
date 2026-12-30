import {
  beforeRangeText,
  defaultSearchForm,
  onlyDay,
  openSearch,
  searchedHistoryHref,
  chosenSubset,
  orderHistoryHref,
  searchProblem,
  toPreparationSearch,
  withoutStart,
  withPeriod,
} from './preparation-search';

const now = new Date(2026, 11, 8, 10);

describe('preparation search form', () => {
  it('opens on the last three months, today included', () => {
    expect(defaultSearchForm(now)).toEqual({
      period: '3m',
      orderedFrom: '2026-09-10',
      orderedTo: '2026-12-08',
      channel: '',
      holder: '',
      keyword: '',
    });
  });

  it('sets the range from a period and keeps the dates for a custom one', () => {
    const form = defaultSearchForm(now);

    expect(withPeriod(form, 'today', now)).toMatchObject({
      orderedFrom: '2026-12-08',
      orderedTo: '2026-12-08',
    });
    expect(withPeriod(form, 'week', now)).toMatchObject({
      orderedFrom: '2026-12-02',
    });
    expect(withPeriod(form, 'custom', now)).toEqual({
      ...form,
      period: 'custom',
    });
  });

  it('sends only the conditions that are set', () => {
    expect(
      toPreparationSearch({
        period: 'custom',
        orderedFrom: '',
        orderedTo: '2026-12-08',
        channel: 'coupang',
        holder: '',
        keyword: '  ',
      })
    ).toEqual({ orderedTo: '2026-12-08', channels: ['coupang'] });
    expect(
      toPreparationSearch({ ...defaultSearchForm(now), holder: 'own' })
    ).toEqual({
      orderedFrom: '2026-09-10',
      orderedTo: '2026-12-08',
      holders: ['own'],
    });
  });

  it('검색어는 앞뒤 빈칸을 떼어 보내고, 조건을 모두 풀 때 함께 지운다', () => {
    const form = { ...defaultSearchForm(now), keyword: ' 가나 ' };

    expect(toPreparationSearch(form).keyword).toBe('가나');
    expect(toPreparationSearch(openSearch(form))).toEqual({});
  });

  it('검색어로 찾은 줄은 주소에 검색어를 싣지 않고 찾은 상자만 넘긴다', () => {
    const search = { keyword: '가나', kind: 'general' as const };
    const href = searchedHistoryHref('w1', 'ready', 2, search, ['s1', 's2']);

    expect(href).toContain('boxShipments=s1%2Cs2');
    expect(decodeURIComponent(href ?? '')).not.toContain('가나');
    // 다 불러오지 않았거나 넘길 수 있는 수를 넘으면 다른 주문이 섞이므로 링크를 두지 않는다
    expect(searchedHistoryHref('w1', 'ready', 3, search, ['s1', 's2'])).toBe(
      undefined
    );
    expect(searchedHistoryHref('w1', 'ready', 0, search, [])).toBe(undefined);
    expect(
      searchedHistoryHref(
        'w1',
        'ready',
        201,
        search,
        Array.from({ length: 201 }, (_, i) => String(i))
      )
    ).toBe(undefined);
  });

  it('refuses a start date after the end date', () => {
    expect(
      searchProblem({
        ...defaultSearchForm(now),
        orderedFrom: '2026-12-09',
      })
    ).toBe('시작일이 종료일보다 늦습니다.');
    expect(searchProblem(defaultSearchForm(now))).toBeNull();
  });

  it('narrows to one day or opens the start, keeping the other conditions', () => {
    const form = { ...defaultSearchForm(now), channel: 'naver' };

    expect(onlyDay(form, '2026-12-03')).toEqual({
      ...form,
      period: 'custom',
      orderedFrom: '2026-12-03',
      orderedTo: '2026-12-03',
    });
    expect(withoutStart(form)).toEqual({
      ...form,
      period: 'custom',
      orderedFrom: '',
    });
  });

  it('names the hidden old boxes by the period, or by the start date for a custom range', () => {
    expect(beforeRangeText(defaultSearchForm(now))).toBe('3개월보다 오래된');
    expect(
      beforeRangeText({ ...defaultSearchForm(now), period: 'custom' })
    ).toBe('2026-09-10보다 앞선');
  });

  it('opens the order history with only the orders in one row of boxes', () => {
    expect(
      orderHistoryHref('w1', 'ready', 12, {
        orderedFrom: '2026-09-10',
        orderedTo: '2026-12-08',
        channels: ['naver', 'coupang'],
        holders: ['own'],
        kind: 'apart',
      })
    ).toBe(
      '/order/history?boxWarehouse=w1&boxRow=ready&boxCount=12&boxFrom=2026-09-10&boxTo=2026-12-08&boxChannels=naver%2Ccoupang&boxHolders=own&boxKind=apart'
    );
    expect(orderHistoryHref('w1', 'all', 0, {})).toBe(
      '/order/history?boxWarehouse=w1&boxRow=all&boxCount=0'
    );
  });

  it('carries the chosen boxes and counts only them', () => {
    expect(orderHistoryHref('w1', 'partial', 20, {}, ['s1', 's2'])).toBe(
      '/order/history?boxWarehouse=w1&boxRow=partial&boxCount=2&boxShipments=s1%2Cs2'
    );
    expect(orderHistoryHref('w1', 'partial', 20, {}, [])).toBe(
      '/order/history?boxWarehouse=w1&boxRow=partial&boxCount=20'
    );
  });

  it('passes boxes only when some but not all of the row are chosen', () => {
    expect(chosenSubset(['a'], 3)).toEqual(['a']);
    expect(chosenSubset([], 3)).toBeUndefined();
    expect(chosenSubset(['a', 'b', 'c'], 3)).toBeUndefined();
    expect(
      chosenSubset(
        Array.from({ length: 201 }, (_, i) => String(i)),
        500
      )
    ).toBeUndefined();
  });
});
