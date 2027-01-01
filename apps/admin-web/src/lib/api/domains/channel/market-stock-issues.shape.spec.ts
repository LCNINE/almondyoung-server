import { toMarketStockIssues } from './market-stock-issues.shape';

const issue = {
  channel: 'naver',
  channelItemId: 'n1',
  sendError: '이 상품에 없는 옵션입니다',
  stuckOrderIds: ['o1'],
};

describe('toMarketStockIssues', () => {
  it('벗겨진 본문과 {data} 본문을 모두 받는다', () => {
    expect(toMarketStockIssues([issue])).toEqual([issue]);
    expect(toMarketStockIssues({ data: [issue] })).toEqual([issue]);
    expect(
      toMarketStockIssues({ data: [{ ...issue, sendError: null }] })
    ).toEqual([{ ...issue, sendError: null }]);
  });

  it('모양이 다르면 null 이다 — 빈 목록으로 읽으면 «문제 없음»이 된다', () => {
    for (const body of [
      null,
      {},
      { data: {} },
      { data: [{ ...issue, channelItemId: 1 }] },
      { data: [{ ...issue, sendError: undefined }] },
      { data: [{ ...issue, stuckOrderIds: 'o1' }] },
    ])
      expect(toMarketStockIssues(body)).toBeNull();
  });
});
