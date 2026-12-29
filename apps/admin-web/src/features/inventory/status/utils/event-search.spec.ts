import {
  draftError,
  freshDraft,
  newDraft,
  pickPeriod,
  toTerms,
} from './event-search';

const TODAY = '2026-12-28';
const draft = newDraft('', TODAY);

describe('newDraft', () => {
  it('입출고일은 오늘, 입력일시는 미지정으로 시작한다', () => {
    expect(draft.occurred).toEqual({ kind: 'today', from: TODAY, to: TODAY });
    expect(draft.recorded.kind).toBe('none');
    expect(toTerms(draft)).toEqual({ from: TODAY, to: TODAY });
  });

  it('주소의 창고가 처음 값이고, 없으면 창고를 보내지 않는다', () => {
    expect(toTerms(newDraft('w-1', TODAY)).warehouseId).toBe('w-1');
    expect(toTerms(draft).warehouseId).toBeUndefined();
  });
});

describe('pickPeriod', () => {
  it.each([
    ['yesterday', '2026-12-27', '2026-12-27'],
    ['today', '2026-12-28', '2026-12-28'],
    ['week', '2026-12-22', '2026-12-28'],
    ['month', '2026-11-29', '2026-12-28'],
  ] as const)('%s 는 %s ~ %s 다', (kind, from, to) => {
    expect(pickPeriod(draft.occurred, kind, TODAY)).toEqual({ kind, from, to });
  });

  it('미지정과 임의기간은 보이던 날짜를 그대로 둔다', () => {
    const week = pickPeriod(draft.occurred, 'week', TODAY);

    expect(pickPeriod(week, 'custom', TODAY)).toEqual({
      ...week,
      kind: 'custom',
    });
    expect(pickPeriod(week, 'none', TODAY)).toEqual({ ...week, kind: 'none' });
  });

  it('화면을 켜 둔 채 날이 바뀌면 검색할 때의 오늘을 쓴다', () => {
    expect(toTerms(freshDraft(draft, '2026-12-29'))).toMatchObject({
      from: '2026-12-29',
      to: '2026-12-29',
    });
  });
});

describe('draftError', () => {
  const none = pickPeriod(draft.occurred, 'none', TODAY);
  const custom = (from: string, to: string) =>
    ({ kind: 'custom', from, to }) as const;

  it('둘 다 미지정이면 하나를 고르게 한다', () => {
    expect(draftError({ ...draft, occurred: none })).toBe(
      '입출고일이나 입력일시 중 하나는 골라 주세요'
    );
    expect(
      draftError({
        ...draft,
        occurred: none,
        recorded: pickPeriod(draft.recorded, 'today', TODAY),
      })
    ).toBe('');
  });

  it.each(['occurred', 'recorded'] as const)(
    '%s 기간을 92일까지 받는다',
    (key) => {
      expect(
        draftError({ ...draft, [key]: custom('2026-01-01', '2026-04-02') })
      ).toBe('');
      expect(
        draftError({ ...draft, [key]: custom('2026-01-01', '2026-04-03') })
      ).toBe('기간은 92일까지 볼 수 있어요');
      expect(draftError({ ...draft, [key]: custom('', '2026-04-03') })).toBe(
        '기간을 넣어 주세요'
      );
    }
  );
});

describe('toTerms', () => {
  it('고른 조건만 싣고, 검색어가 없으면 검색 기준도 뺀다', () => {
    expect(toTerms({ ...draft, searchBy: 'barcode', search: '  ' })).toEqual({
      from: TODAY,
      to: TODAY,
    });
    expect(
      toTerms({
        ...draft,
        searchBy: 'barcode',
        search: ' 100 ',
        occurred: pickPeriod(draft.occurred, 'none', TODAY),
        recorded: pickPeriod(draft.recorded, 'yesterday', TODAY),
        warehouseId: 'w-1',
        supplierId: 's-1',
        actorId: 'u-1',
        type: 'out',
        noteStatus: 'done',
      })
    ).toEqual({
      searchBy: 'barcode',
      search: '100',
      recordedFrom: '2026-12-27',
      recordedTo: '2026-12-27',
      warehouseId: 'w-1',
      supplierId: 's-1',
      actorId: 'u-1',
      type: 'out',
      noteStatus: 'done',
    });
  });
});
