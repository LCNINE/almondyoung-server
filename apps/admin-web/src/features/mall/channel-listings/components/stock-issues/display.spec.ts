import type { MarketStockIssue } from '@/lib/api/domains/channel/market-stock-issues.shape';
import { issueLines, issuesOfSite } from './display';

const issue = (rest: Partial<MarketStockIssue>): MarketStockIssue => ({
  channel: 'naver',
  channelItemId: 'n1',
  sendError: null,
  stuckOrderIds: [],
  ...rest,
});

describe('issuesOfSite', () => {
  it('고른 채널의 문제만 남긴다 — 다른 마켓에 같은 번호가 있을 수 있다', () => {
    const naver = issue({});
    const coupang = issue({ channel: 'coupang' });

    expect(issuesOfSite([naver, coupang], 'coupang')).toEqual([coupang]);
    expect(issuesOfSite([naver, coupang], undefined)).toEqual([]);
    expect(issuesOfSite(undefined, 'naver')).toEqual([]);
  });
});

describe('issueLines', () => {
  it('전송 실패는 이유를 붙인다', () => {
    expect(
      issueLines(issue({ sendError: '이 상품에 없는 옵션입니다' }))
    ).toEqual(['재고 전송 실패: 이 상품에 없는 옵션입니다']);
  });

  it('들어오지 않은 주문은 번호를 세 개까지 보이고 나머지는 센다', () => {
    expect(issueLines(issue({ stuckOrderIds: ['o1'] }))).toEqual([
      '1시간 넘게 들어오지 않은 주문이 있어 재고를 적게 보냅니다: o1',
    ]);
    expect(
      issueLines(issue({ stuckOrderIds: ['o1', 'o2', 'o3', 'o4', 'o5'] }))
    ).toEqual([
      '1시간 넘게 들어오지 않은 주문이 있어 재고를 적게 보냅니다: o1, o2, o3 외 2건',
    ]);
  });

  it('둘 다면 두 줄이다', () => {
    expect(
      issueLines(issue({ sendError: '네이버 404', stuckOrderIds: ['o1'] }))
    ).toHaveLength(2);
  });
});
