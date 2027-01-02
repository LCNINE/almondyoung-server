import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { NO_MANUAL_VENDOR, SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';
import { channelOrderNoLike } from '../manual-order-input/channel-order-no-like';
import { normalizeTrackingNo } from '../sellmate-waybill/sellmate-waybill-correction.rules';
import { kstDayEndInclusive, kstDayStart } from '../utils/kst-date.util';
import { csOrderSearchConditions } from './cs-order-search-filter';

export type SalesOrderListFilter = Omit<SalesOrderFilterDto, 'limit' | 'offset'>;

// 주문 id 전부를 바인드 값 하나(배열 문자열)로 싣는다 — 하나씩 실으면 수만 건에서 파라미터 한도를 넘는다.
// 값은 DB 에서 읽은 uuid 라 따옴표·쉼표가 없다
function uuidArray(ids: readonly string[]): SQL {
  return sql`${`{${ids.join(',')}}`}::uuid[]`;
}

// createdAt 동률(대량수입) 시 페이지 경계에서 행이 밀리지 않게 id 로 2차 정렬한다.
// 송장 출력 조건이면 그 화면에 나오는 순서(주문 id 를 모은 순서) 그대로다
export function salesOrderListOrder(
  sort: SalesOrderFilterDto['sort'],
  preparationOrderIds?: readonly string[],
  csSearch?: Pick<SalesOrderFilterDto, 'keyword' | 'keywordType' | 'csExactOrderNoFirst'>,
): SQL[] {
  if (preparationOrderIds && preparationOrderIds.length > 0) {
    return [
      sql`array_position(${uuidArray(preparationOrderIds)}, ${wmsTables.salesOrders.id})`,
      asc(wmsTables.salesOrders.id),
    ];
  }

  const direction = sort === 'oldest' ? asc : desc;

  if (
    csSearch?.csExactOrderNoFirst &&
    csSearch.keyword?.trim() &&
    (!csSearch.keywordType || ['all', 'orderNo'].includes(csSearch.keywordType))
  ) {
    const raw = csSearch.keyword.trim();
    const displayNo = extractDisplayOrderNo(raw);

    return [
      sql`case when ${wmsTables.salesOrders.channelOrderId} = ${raw}
        ${displayNo ? sql`or ${wmsTables.salesOrders.displayOrderNo} = ${displayNo}` : sql``}
        then 0 else 1 end`,
      direction(wmsTables.salesOrders.createdAt),
      direction(wmsTables.salesOrders.id),
    ];
  }

  return [direction(wmsTables.salesOrders.createdAt), direction(wmsTables.salesOrders.id)];
}

// preparationOrderIds: 송장 출력 조건을 푼 주문 id(PreparationOrderIdsReader). 조건이 있으면 꼭 넘긴다
export function salesOrderListWhere(
  trx: DbTx,
  params: SalesOrderListFilter,
  preparationOrderIds?: readonly string[],
  personalKeywords: 'include' | 'exclude' = 'exclude',
): SQL | undefined {
  const S = wmsTables;

  // ── 상관 서브쿼리 헬퍼: 현재 주문에 조건을 만족하는 라인이 있다 ──
  const lineExists = (cond: SQL) =>
    exists(
      trx
        .select({ x: sql`1` })
        .from(S.salesOrderLines)
        .where(and(eq(S.salesOrderLines.salesOrderId, S.salesOrders.id), cond)),
    );

  const conditions: SQL[] = [];

  if ((params.preparationWarehouseId || params.preparationRow) && !preparationOrderIds) {
    throw new Error('preparation filter needs resolved sales order ids');
  }

  if (preparationOrderIds) {
    conditions.push(sql`${S.salesOrders.id} = any(${uuidArray(preparationOrderIds)})`);
  }

  if (params.startDate) {
    // KST 달력일 00:00 부터 (order_date 는 UTC 저장)
    conditions.push(gte(S.salesOrders.orderDate, kstDayStart(params.startDate)));
  }
  if (params.endDate) {
    // KST 달력일 23:59:59.999 까지 (inclusive)
    conditions.push(lte(S.salesOrders.orderDate, kstDayEndInclusive(params.endDate)));
  }
  const channels = [...new Set([...(params.channels ?? []), ...(params.channel ? [params.channel] : [])])];

  if (channels.length > 0) {
    conditions.push(inArray(S.salesOrders.salesChannel, channels));
  }

  if (params.manualVendorId) {
    conditions.push(
      params.manualVendorId === NO_MANUAL_VENDOR
        ? isNull(S.salesOrders.manualVendorId)
        : eq(S.salesOrders.manualVendorId, params.manualVendorId),
    );
  }

  if (params.manualInputBatchId) {
    conditions.push(eq(S.salesOrders.manualInputBatchId, params.manualInputBatchId));
  }

  if (params.walletIntentIds && params.walletIntentIds.length > 0) {
    conditions.push(inArray(S.salesOrders.walletIntentId, params.walletIntentIds));
  }

  if (params.status) {
    conditions.push(eq(S.salesOrders.status, params.status));
  }

  // ── 구분(typeGroup): 재고/매칭 상태 파생 (주문 단위) ──
  switch (params.typeGroup) {
    case 'pending':
      conditions.push(eq(S.salesOrders.status, 'pending'));
      break;
    case 'unmatched': // 매칭안됨: 매칭이 없어 FO 생성을 기다리는 주문. 대기열이 라인 구성 판정의 결과다
      conditions.push(
        exists(
          trx
            .select({ x: sql`1` })
            .from(S.fulfillmentOrderCreationBacklogs)
            .where(
              and(
                eq(S.fulfillmentOrderCreationBacklogs.salesOrderId, S.salesOrders.id),
                eq(S.fulfillmentOrderCreationBacklogs.status, 'awaiting_matching'),
              ),
            ),
        ),
      );
      break;
    case 'direct': // 직배송: 입점사 상자 존재(K3 PR4) — FO 모드가 아니다
      conditions.push(
        exists(
          trx
            .select({ x: sql`1` })
            .from(S.shipments)
            .innerJoin(S.shipmentLines, eq(S.shipmentLines.shipmentId, S.shipments.id))
            .innerJoin(S.fulfillmentOrderItems, eq(S.fulfillmentOrderItems.id, S.shipmentLines.fulfillmentOrderItemId))
            .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
            .where(
              and(
                eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
                isNotNull(S.shipments.supplierId),
                params.directAwaitingInvoice
                  ? inArray(S.shipments.status, ['draft', 'planned'])
                  : notInArray(S.shipments.status, ['canceled', 'superseded']),
              ),
            ),
        ),
      );
      break;
    case 'all':
    default:
      if (params.excludeTerminal) {
        conditions.push(notInArray(S.salesOrders.status, ['cancelled', 'timeout']));
      }
      break;
  }

  // ── 환불 결정 전·실패만 ──
  // 어드민 주문내역 화면(use-order-rows)의 refundStatus 도출과 동일 규칙:
  //   effectiveLink = (미완료 manual_pending 링크) ?? (최신 링크)
  //   이 링크가 failed/manual_pending/requested 면 이슈. → 아래 세 조건의 OR 로 정확히 재현.
  //   ① 미완료 manual_pending 링크 존재 (succeeded·waived 가 completedRefundLinkId 로 닫지 않은 것.
  //      뒤에 무관한 succeeded 가 생겨도 여전히 미처리로 노출)
  //   ② 최신 링크가 failed
  //   ③ 최신 링크가 requested (환불을 요청만 하고 결과 기록이 안 온 채 멈춘 건)
  // 주문 상태는 묻지 않는다 — core 가 돈을 쥔 주문은 취소 전에도 환불 결정 대기(manual_pending)가 생긴다.
  // 링크 앵커: sourceType='sales_order', sourceId=SO (store-sales-orders 와 동일).
  if (params.refundIssueOnly) {
    const REFUND_RELATION = 'cancellation_linked_wallet_refund';
    const mp = alias(S.businessLinks, 'refund_mp'); // manual_pending 후보
    const completion = alias(S.businessLinks, 'refund_completion'); // mp 를 종결한 succeeded·waived
    const failedLink = alias(S.businessLinks, 'refund_failed'); // failed 후보
    const laterLink = alias(S.businessLinks, 'refund_later'); // failedLink 이후 링크
    const requestedLink = alias(S.businessLinks, 'refund_requested'); // requested 후보
    const laterOfRequested = alias(S.businessLinks, 'refund_later_req'); // requestedLink 이후 링크

    // ① 아직 종결되지 않은 manual_pending 링크
    const uncompletedManualPending = exists(
      trx
        .select({ x: sql`1` })
        .from(mp)
        .where(
          and(
            eq(mp.sourceType, 'sales_order'),
            eq(mp.sourceId, S.salesOrders.id),
            eq(mp.relationName, REFUND_RELATION),
            sql`${mp.metadata}->>'refundStatus' = 'manual_pending'`,
            notExists(
              trx
                .select({ x: sql`1` })
                .from(completion)
                .where(
                  and(
                    eq(completion.relationName, REFUND_RELATION),
                    sql`${completion.metadata}->>'refundStatus' IN ('succeeded', 'waived')`,
                    sql`${completion.metadata}->>'completedRefundLinkId' = ${mp.id}::text`,
                  ),
                ),
            ),
          ),
        ),
    );

    // ② 최신 링크가 failed
    const latestIsFailed = exists(
      trx
        .select({ x: sql`1` })
        .from(failedLink)
        .where(
          and(
            eq(failedLink.sourceType, 'sales_order'),
            eq(failedLink.sourceId, S.salesOrders.id),
            eq(failedLink.relationName, REFUND_RELATION),
            sql`${failedLink.metadata}->>'refundStatus' = 'failed'`,
            notExists(
              trx
                .select({ x: sql`1` })
                .from(laterLink)
                .where(
                  and(
                    eq(laterLink.sourceType, 'sales_order'),
                    eq(laterLink.sourceId, S.salesOrders.id),
                    eq(laterLink.relationName, REFUND_RELATION),
                    gt(laterLink.createdAt, failedLink.createdAt),
                  ),
                ),
            ),
          ),
        ),
    );

    // ③ 최신 링크가 requested
    const latestIsRequested = exists(
      trx
        .select({ x: sql`1` })
        .from(requestedLink)
        .where(
          and(
            eq(requestedLink.sourceType, 'sales_order'),
            eq(requestedLink.sourceId, S.salesOrders.id),
            eq(requestedLink.relationName, REFUND_RELATION),
            sql`${requestedLink.metadata}->>'refundStatus' = 'requested'`,
            notExists(
              trx
                .select({ x: sql`1` })
                .from(laterOfRequested)
                .where(
                  and(
                    eq(laterOfRequested.sourceType, 'sales_order'),
                    eq(laterOfRequested.sourceId, S.salesOrders.id),
                    eq(laterOfRequested.relationName, REFUND_RELATION),
                    gt(laterOfRequested.createdAt, requestedLink.createdAt),
                  ),
                ),
            ),
          ),
        ),
    );

    conditions.push(or(uncompletedManualPending, latestIsFailed, latestIsRequested)!);
  }

  // ── 키워드 검색 ──
  // 기본·보조 검색은 각각 주문 단위 조건이다. 두 조건이 있으면 아래 conditions 의 AND 로 묶는다.
  for (const [keyword, keywordType] of [
    [params.keyword, params.keywordType],
    [params.secondaryKeyword, params.secondaryKeywordType],
  ] as const) {
    if (!keyword?.trim()) continue;

    const raw = keyword.trim();
    const kw = `%${raw}%`;
    // 고객이 보는 주문번호는 식별자다. `%3900%` 로 부분일치시키면 13900·39001 이 딸려오므로
    // 등호로 맞춘다. 운영자가 화면·알림에서 옮겨 적는 표기(`20260910-3900`, `#3900`, `3900`)를
    // 모두 같은 번호로 읽도록 여기서 한 번만 정규화한다.
    const displayNo = extractDisplayOrderNo(raw);
    const orderNoCond = or(
      channelOrderNoLike(kw),
      eq(S.salesOrders.channelOrderId, raw),
      sql`${S.salesOrders.id}::text ILIKE ${kw}`,
      ...(displayNo ? [eq(S.salesOrders.displayOrderNo, displayNo)] : []),
    )!;
    const receiverCond = or(
      sql`${S.salesOrders.shippingAddress}->>'recipientName' ILIKE ${kw}`,
      ilike(S.salesOrders.customerName, kw),
    )!;
    const phoneCond = or(
      ilike(S.salesOrders.customerPhone, kw),
      sql`${S.salesOrders.shippingAddress}->>'phone' ILIKE ${kw}`,
    )!;
    const productCond = lineExists(ilike(S.salesOrderLines.productName, kw));
    const trackingCond = () => {
      const trackingNumbers = [...new Set([raw, normalizeTrackingNo(raw)])];

      return or(
        exists(
          trx
            .select({ x: sql`1` })
            .from(S.sellmateWaybills)
            .where(
              and(
                eq(S.sellmateWaybills.salesOrderId, S.salesOrders.id),
                inArray(S.sellmateWaybills.trackingNo, trackingNumbers),
                isNull(S.sellmateWaybills.voidedAt),
              ),
            ),
        ),
        exists(
          trx
            .select({ x: sql`1` })
            .from(S.waybills)
            .innerJoin(S.shipments, eq(S.shipments.id, S.waybills.shipmentId))
            .innerJoin(S.shipmentLines, eq(S.shipmentLines.shipmentId, S.shipments.id))
            .innerJoin(S.fulfillmentOrderItems, eq(S.fulfillmentOrderItems.id, S.shipmentLines.fulfillmentOrderItemId))
            .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
            .where(
              and(
                eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
                inArray(S.waybills.trackingNo, trackingNumbers),
                notInArray(S.waybills.status, ['voided', 'failed', 'abandoned']),
                notInArray(S.shipments.status, ['canceled', 'superseded']),
              ),
            ),
        ),
      )!;
    };
    switch (keywordType) {
      case 'orderNo':
        conditions.push(orderNoCond);
        break;
      case 'receiver':
        conditions.push(personalKeywords === 'include' ? receiverCond : sql`false`);
        break;
      case 'phone':
        conditions.push(personalKeywords === 'include' ? phoneCond : sql`false`);
        break;
      case 'product':
        conditions.push(productCond);
        break;
      case 'trackingNo':
        conditions.push(trackingCond());
        break;
      case 'all':
      default:
        conditions.push(
          personalKeywords === 'include'
            ? or(orderNoCond, receiverCond, phoneCond, productCond)!
            : or(orderNoCond, productCond)!,
        );
        break;
    }
  }

  conditions.push(...csOrderSearchConditions(trx, params));

  return conditions.length > 0 ? and(...conditions) : undefined;
}
