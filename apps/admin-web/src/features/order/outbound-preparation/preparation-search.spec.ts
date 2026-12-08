import {
  beforeRangeText,
  defaultSearchForm,
  onlyDay,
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
