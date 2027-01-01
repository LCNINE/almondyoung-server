import { extractDisplayOrderNo } from '../../sales-order/utils/display-order-no.util';

export interface PreparationKeywordSearch {
  keyword: string;
  // 받는 분을 볼 수 있는 사람만 이름으로 찾는다. 아니면 가려진 이름을 검색 결과로 알아낼 수 있다
  searchesRecipient: boolean;
}

export interface PreparationKeywordFacts {
  // 상자에 든 주문. 합포장이면 여럿
  orders: readonly { displayOrderNo: string | null; channelOrderId: string | null }[];
  recipientName: string | null;
}

export function matchPreparationKeyword(search: PreparationKeywordSearch, box: PreparationKeywordFacts): boolean {
  const keyword = search.keyword.trim().toLowerCase();
  const displayNo = extractDisplayOrderNo(keyword);

  return (
    box.orders.some((order) => matchesOrderNo(keyword, displayNo, order)) ||
    (search.searchesRecipient && !!box.recipientName?.toLowerCase().includes(keyword))
  );
}

function matchesOrderNo(
  keyword: string,
  displayNo: string | null,
  { displayOrderNo, channelOrderId }: PreparationKeywordFacts['orders'][number],
): boolean {
  if (channelOrderId?.toLowerCase() === keyword) {
    return true;
  }

  // 자사몰 번호는 식별자라 등호로만 맞춘다. 일부로 맞추면 390 에 3900·13900 이 딸려 온다
  if (displayOrderNo && /^\d+$/.test(displayOrderNo)) {
    return displayOrderNo === displayNo;
  }

  return !!(displayOrderNo ?? channelOrderId)?.toLowerCase().includes(keyword);
}
