import type { OrderHistoryFilter } from '../contexts/filter.context';
import { preparationQuery } from './preparation-condition';
import type {
  OrderKeywordType,
  SalesOrdersQuery,
} from '@/lib/types/dto/orders';

export const PAGE_SIZE = 50;

const KEYWORD_TYPE_MAP: Record<string, OrderKeywordType> = {
  통합검색: 'all',
  주문번호: 'orderNo',
  수령자: 'receiver',
  연락처: 'phone',
  상품명: 'product',
};

export function buildQuery(
  filter: OrderHistoryFilter,
  page: number,
  pageSize = PAGE_SIZE
): SalesOrdersQuery {
  const keyword = filter.keyword?.trim() || undefined;
  // 환불이슈 모드는 '취소주문 중 환불 실패/수동'이므로 구분(typeGroup)·취소제외와 상충한다.
  // 이 모드에선 구분/취소제외를 무시해 항상 정상 조회되게 한다.
  const refundIssueOnly = filter.refundIssueOnly || undefined;
  // 주문번호는 주문 하나를 지목하는 검색이다. 기본 필터가 기간=오늘·구분=주문 미확정이라,
  // 어제 주문번호를 넣으면 그 주문이 멀쩡히 있는데도 0건이 나왔다 — 이게 "검색이 안 된다"의
  // 실제 원인이었다. 지목 검색일 땐 기간·구분·취소제외를 걸지 않는다 (화면에도 그렇게 적는다).
  const isOrderNoLookup =
    !refundIssueOnly && !!keyword && filter.keywordType === '주문번호';

  // 한 번에 올린 주문의 주문일자가 서로 다를 수 있어 차수로 볼 때는 기간을 걸지 않는다.
  // 송장 출력 조건도 그 화면의 주문일 기준으로 이미 골랐으니 이 화면의 기간·구분을 걸지 않는다
  const preparation = filter.preparation;
  const anyType = refundIssueOnly || isOrderNoLookup || !!preparation;
  // 송장을 기다리는 직배 주문은 언제 들어온 것이든 처리해야 할 일이라 기간을 걸지 않는다
  const directAwaitingInvoice =
    !anyType && filter.type === 'direct' && filter.directAwaitingInvoice;
  const anyDate =
    isOrderNoLookup ||
    !!filter.manualInputBatchId ||
    !!preparation ||
    directAwaitingInvoice;

  return {
    channels: filter.channels.length > 0 ? filter.channels : undefined,
    manualVendorId: filter.manualVendorId,
    manualInputBatchId: filter.manualInputBatchId,
    ...(preparation && preparationQuery(preparation)),
    startDate: anyDate ? undefined : filter.dateFrom,
    endDate: anyDate ? undefined : filter.dateTo,
    typeGroup: anyType ? undefined : filter.type,
    // 취소/타임아웃 제외는 '전체' 구분일 때만 의미
    excludeTerminal:
      !anyType && filter.type === 'all' ? filter.excludeTerminal : undefined,
    refundIssueOnly,
    directAwaitingInvoice: directAwaitingInvoice || undefined,
    keyword,
    keywordType: keyword
      ? (KEYWORD_TYPE_MAP[filter.keywordType] ?? 'all')
      : undefined,
    // 송장 출력 조건이면 서버가 그 화면의 상자 순서로 준다
    sort: !preparation && filter.sort === 'oldest' ? 'oldest' : undefined,
    limit: pageSize,
    offset: page * pageSize,
  };
}
