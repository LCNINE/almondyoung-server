import { draftToQuery, emptyDraft, itemDraft } from './search-query';

const TODAY = '2026-12-14';

describe('draftToQuery', () => {
  it('기본값이면 날짜·분류·검색어를 보내지 않는다', () => {
    expect(draftToQuery(emptyDraft('ch', TODAY), TODAY)).toEqual({
      salesChannelId: 'ch',
      linkStatus: 'all',
      exposure: 'all',
      soldOut: 'all',
      inStockOnly: undefined,
      categoryId: undefined,
      keywordType: 'product_name',
      keyword: undefined,
    });
  });

  it('일주일은 오늘 포함 7일, 한달은 30일이다', () => {
    const week = draftToQuery(
      { ...emptyDraft('ch', TODAY), datePreset: 'week' },
      TODAY
    );
    const month = draftToQuery(
      { ...emptyDraft('ch', TODAY), datePreset: 'month' },
      TODAY
    );

    expect([week.createdFrom, week.createdTo]).toEqual(['2026-12-08', TODAY]);
    expect(month.createdFrom).toBe('2026-11-15');
  });

  it('임의기간은 입력한 날짜를 그대로 쓰고 검색어 앞뒤 공백을 지운다', () => {
    const query = draftToQuery(
      {
        ...emptyDraft('ch', TODAY),
        datePreset: 'custom',
        createdFrom: '2026-01-01',
        createdTo: '2026-01-31',
        keyword: ' 펄 ',
      },
      TODAY
    );

    expect(query).toMatchObject({
      createdFrom: '2026-01-01',
      createdTo: '2026-01-31',
      keyword: '펄',
    });
  });
});

describe('itemDraft', () => {
  it('채널 상품 하나만 찾고 다른 조건은 걸지 않는다 — 걸려 있으면 고른 상품이 안 보인다', () => {
    expect(draftToQuery(itemDraft('ch', '123', TODAY), TODAY)).toEqual({
      ...draftToQuery(emptyDraft('ch', TODAY), TODAY),
      keywordType: 'channel_item_id',
      keyword: '123',
    });
  });
});
