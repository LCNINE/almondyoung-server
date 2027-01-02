import type { MarketStockIssue } from '@/lib/api/domains/channel/market-stock-issues.shape';

const SHOWN_ORDERS = 3;

export function issuesOfSite(
  issues: MarketStockIssue[] | undefined,
  site: string | undefined
): MarketStockIssue[] {
  return (issues ?? []).filter((issue) => issue.channel === site);
}

/** 문제 하나에 한 줄 */
export function issueLines({
  sendError,
  stuckOrderIds,
}: MarketStockIssue): string[] {
  const lines: string[] = [];
  if (sendError !== null) lines.push(`재고 전송 실패: ${sendError}`);
  if (stuckOrderIds.length > 0) {
    const hidden = stuckOrderIds.length - SHOWN_ORDERS;
    const ids = stuckOrderIds.slice(0, SHOWN_ORDERS).join(', ');
    lines.push(
      `1시간 넘게 들어오지 않은 주문이 있어 재고를 적게 보냅니다: ${ids}${hidden > 0 ? ` 외 ${hidden}건` : ''}`
    );
  }

  return lines;
}
