// src/lib/api/domains/channel/market-stock-issues.shape.ts
//
// 마켓 재고 전송 문제(#1246) 응답의 순수 정형화 함수. 서버 원형은
// apps/channel-adapter/src/controllers/market-stock-issues.controller.ts.
// 모양이 다르면 null (빈 목록으로 그리면 «문제 없음»으로 읽힌다).

export interface MarketStockIssue {
  /** 채널의 site (`naver`·`coupang`) */
  channel: string;
  channelItemId: string;
  sendError: string | null;
  /** 수집한 지 1시간이 넘도록 core 에 없는 마켓 주문번호 */
  stuckOrderIds: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIssue(raw: unknown): MarketStockIssue | null {
  if (!isRecord(raw)) return null;
  const { channel, channelItemId, sendError, stuckOrderIds } = raw;
  if (
    typeof channel !== 'string' ||
    typeof channelItemId !== 'string' ||
    (sendError !== null && typeof sendError !== 'string') ||
    !Array.isArray(stuckOrderIds) ||
    !stuckOrderIds.every((id): id is string => typeof id === 'string')
  )
    return null;

  return { channel, channelItemId, sendError, stuckOrderIds };
}

export function toMarketStockIssues(body: unknown): MarketStockIssue[] | null {
  const list = isRecord(body) ? body.data : body;
  if (!Array.isArray(list)) return null;
  const issues = list.map(toIssue).filter((issue) => issue !== null);

  return issues.length === list.length ? issues : null;
}
