import {
  deliveryMessageParams,
  deliveryMessageStateFromParams,
  periodError,
} from './delivery-message-url';

const TODAY = '2026-11-30';
const read = (query: string) =>
  deliveryMessageStateFromParams(new URLSearchParams(query), TODAY);

describe('배송메시지 조건과 주소', () => {
  it('빈 주소는 최근 7일, 강조만, 첫 쪽이다', () => {
    expect(read('')).toEqual({
      filter: {
        from: '2026-11-24',
        to: '2026-11-30',
        salesChannel: undefined,
        stage: 'all',
        highlightedOnly: true,
        keywordType: 'all',
        keyword: '',
      },
      page: 1,
    });
  });

  it('조건을 주소로 쓰고 그대로 다시 읽는다', () => {
    const state = {
      filter: {
        from: '2026-11-01',
        to: '2026-11-10',
        salesChannel: 'naver' as const,
        stage: 'before_waybill' as const,
        highlightedOnly: false,
        keywordType: 'orderNo' as const,
        keyword: '',
      },
      page: 3,
    };

    expect(
      read(deliveryMessageParams(state.filter, state.page).toString())
    ).toEqual(
      state
    );
  });

  it('검색어는 주소에 적지도 읽지도 않고 검색 종류만 남긴다', () => {
    const { filter } = read('kt=orderNo&q=김고객');

    expect(filter).toMatchObject({ keywordType: 'orderNo', keyword: '' });
    expect(
      deliveryMessageParams({ ...filter, keyword: '김고객' }, 1).toString()
    ).toBe('from=2026-11-24&to=2026-11-30&kt=orderNo');
  });

  it('읽을 수 없는 값은 기본값으로 둔다', () => {
    const base = read('');

    expect(
      read('from=2026-02-31&to=x&channel=zz&stage=x&kt=x&page=-1')
    ).toEqual(base);
    expect(read('from=2026-11-10&to=2026-11-01')).toEqual(base);
    expect(read('from=2026-01-01&to=2026-11-01')).toEqual(base);
  });

  it('기간은 뒤집히거나 92일을 넘으면 안 된다', () => {
    expect(periodError('2026-09-01', '2026-12-01')).toBeNull();
    expect(periodError('2026-09-01', '2026-12-02')).toBe(
      '한 번에 최대 92일까지 볼 수 있습니다.'
    );
    expect(periodError('2026-11-02', '2026-11-01')).toBe(
      '시작일이 종료일보다 늦습니다.'
    );
    expect(periodError('', '2026-11-01')).toBe('날짜를 모두 골라 주세요.');
  });
});
