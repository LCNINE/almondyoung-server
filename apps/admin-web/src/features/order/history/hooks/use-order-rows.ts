// src/features/order/history/hooks/use-order-rows.ts

import { useMemo } from 'react';
import { customerApi, orders } from '@/lib/api/domains';
import { useVariantsBatch } from '@/lib/services/products';
import type { SalesOrdersQuery } from '@/lib/types/dto/orders';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import {
  toDigitalLinePhase,
  toShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import type {
  DigitalLinePhase,
  ShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import { formatCustomerOrderNo } from '../utils/customer-order-no';
import type { OptionState } from '../utils/option-text';
import { isOrderLineMatched } from './demo-order-line';
import {
  awaitsSettlementResult,
  toCancelRequestView,
} from '@/lib/api/domains/orders/cancel-request.shape';
import type { CancelRequestView } from '@/lib/api/domains/orders/cancel-request.shape';
export { filterRefundIssueRows } from './refund-filter.utils';
import { refundOfTimeline } from './refund-link.utils';

/** 주문한 회원의 신원. user-service 조회가 실패하면 «없다» 가 아니라 «모른다» 라 전부 undefined. */
type MemberInfo = {
  username?: string;
  loginId?: string;
  email?: string;
  phone?: string;
};

/** 테이블에서 1행 = 주문 라인 1개 */
export type OrderLineRow = {
  rowId: string; // `${orderId}-${lineId}`
  rowSeq: number; // 화면 표시 순번 (1부터)
  orderId: string;
  lineId: string;
  lineIndex: number; // 해당 주문 내 라인 순서 (1부터)
  orderLineCount: number; // 해당 주문의 전체 라인 수 (rowspan 계산용)
  isFirstOfOrder: boolean; // 동일 주문의 첫 번째 라인 여부 (셀 병합 기준)

  // 주문 헤더
  /** 화면·검색·CS 에서 쓰는 «고객 주문번호». 자사몰은 20260910-3900, 외부채널은 채널 주문번호. */
  orderNo: string;
  /** 내부 채널 주문 ID (Medusa order_01J…). 사람이 읽는 값이 아니라 참조·복사용으로만 둔다. */
  channelOrderId: string;
  orderDate: string;
  channel: string;
  /** 수기 주문의 판매처 이름 */
  manualVendorName?: string;
  cancelRequest: CancelRequestView | null;
  phone?: string;
  /** 배송지에 적힌 이름 (= core sales_orders.customer_name). 회원 이름과 다를 수 있다. */
  receiverName?: string;
  /** 배송지 이름과 별개인 «주문한 회원». 비-로그인 외부채널 주문은 전부 undefined. */
  memberId?: string;
  memberLoginId?: string;
  memberName?: string;
  memberEmail?: string;
  customerName?: string; // 하위호환: 주문자 표기 (회원 이름 → 없으면 배송지 이름)
  address?: string;
  postalCode?: string;
  roadAddress?: string;
  detailAddress?: string;
  deliveryNote?: string;
  personalCustomsCode?: string; // 해외직구 개인통관고유부호 (해외직구 주문만)
  totalAmount?: number;
  shippingFee?: number;
  orderStatus: string;
  memo?: string;
  /** 주문 상세를 읽어 메모를 아는지 — 못 읽은 주문의 메모는 «없음»이 아니라 «모름»이다 */
  memoLoaded: boolean;
  workLogs?: { at: string; by: string; label: string }[];

  // 라인
  variantId: string;
  /** 자사몰 상품 주소에 쓰는 상품 ID */
  masterId?: string;
  productName: string;
  optionName?: string;
  optionState?: OptionState;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
  imageUrl?: string;
  skuId?: string;

  /** 현장에서 상자가 빠지기를 기다리는 이 줄의 취소 수량. 옛 core 응답은 0 */
  warehouseCancelPendingQty: number;
  /** 이 주문의 출고주문. 상세를 못 읽었거나 아직 없으면 undefined */
  fulfillmentOrderId?: string;

  // 매칭 상태
  isMatched: boolean;
  isDirect: boolean;

  /** 주문 «출고 단계» — core 가 정한다. 옛 응답·모르는 값은 null (배지를 그리지 않는다) */
  shipmentPhase: ShipmentPhase | null;
  /** 디지털 줄의 다운로드 단계. 디지털이 아니거나 옛 응답이면 null */
  digitalPhase: DigitalLinePhase | null;

  // 취소 주문 환불 상태
  refundStatus?: string;
  /** 환불이 걸린 판매 줄. 모르면 없음(주문의 첫 줄에서 처리) */
  refundLineIds?: string[];

  // 수동완료 대상 business link ID (부분취소가 여러 건인 경우 가장 최근 manual_pending 링크)
  refundLinkId?: string;

  // 부분취소 비례 배분 추정 환불액 (manual_pending 시 운영자 참고용, 실제 환불액이 아님)
  refundEstimateAmount?: number;

  // 환불 실행/안 함을 운영자가 골라야 하는 상태 (첫 라인만 true 가능)
  refundAwaitingDecision?: boolean;
  refundNeedsBalanceReconciliation?: boolean;

  // 부분취소 수동 검토 사유 코드 (운영자 UI 표시용)
  manualReason?: string;

  // Wallet 결제 인텐트 ID (결제 상세 이동용, cancelled 주문에서 사용)
  walletIntentId?: string | null;

  // 전체 주문 라인들 (모달에서 사용)
  lines: Array<{
    id: string;
    variantId: string;
    productName: string;
    optionName?: string;
    quantity: number;
    unitPrice?: number;
    totalPrice?: number;
    skuId?: string;
  }>;
};

export function useSalesOrderRows(
  query: SalesOrdersQuery & {
    _t?: number;
    /** 주면 목록 검색 대신 이 주문들만 읽는다 */
    orderIds?: string[];
  }
) {
  const { orderIds: pickedIds, ...listParams } = query;

  // 1) 목록 (서버 페이지네이션 — 필터·페이지 모두 백엔드가 처리, 한 페이지 = 주문 ≤ limit)
  const listQuery = useQuery({
    queryKey: ['sales-orders', 'list-view', query],
    enabled: pickedIds === undefined || pickedIds.length > 0,
    queryFn: async () => {
      if (pickedIds === undefined) {
        return orders.salesOrders.getSalesOrders(listParams);
      }

      const data = await Promise.all(
        pickedIds.map((id) => orders.salesOrders.getSalesOrder(id))
      );

      return {
        data,
        total: data.length,
        page: 1,
        limit: data.length,
        totalPages: 1,
      };
    },
    staleTime: 30 * 1000,
    // 재조회 중에도 이전 결과를 유지 → 빈 화면/스켈레톤 깜빡임 방지
    placeholderData: keepPreviousData,
  });

  // 2) 상세 병렬 — 현재 페이지의 모든 주문 (페이지가 이미 ≤ limit 이므로 캡 불필요)
  const listOrderIds: string[] =
    listQuery.data?.data.map((i: any) => i.id) ?? [];
  const orderIds = listOrderIds;
  const detailQueries = useQuery({
    queryKey: ['sales-orders', 'details', orderIds],
    enabled: orderIds.length > 0,
    staleTime: 30 * 1000,
    // 페이지 이동으로 대상 주문이 바뀌어도 이전 enrichment 를 유지 (테이블 깜빡임 방지)
    placeholderData: keepPreviousData,
    // 막 시작한 채널 취소 정산의 결과(거절·완료)는 응답 몇 초 뒤 따로 온다 — 그 결과가 올 때까지(최대 2분) 3초마다 다시 읽는다.
    refetchInterval: (query) =>
      awaitsSettlementResult(query.state.data ?? [], Date.now()) ? 3000 : false,
    queryFn: async () => {
      if (!orderIds.length) return [];
      const details = await Promise.all(
        orderIds.map((id: string) =>
          orders.salesOrders.getSalesOrder(id).catch(() => null)
        )
      );
      return details;
    },
  });

  // 3) Variant 맵 (옵션 표시용)
  // 주문 라인에는 옵션 정보가 없고 PIM Variant 에만 있으므로 variantId 로 batch 조회한다.
  const allVariantIds = new Set<string>();
  detailQueries.data?.forEach((detail) => {
    detail?.lines?.forEach((item: any) => {
      if (item?.variantId) allVariantIds.add(item.variantId);
    });
  });
  // 개별 상세조회 실패(reject) 시 목록 응답의 lines 로 폴백하므로 그 variantId 도 포함
  listQuery.data?.data?.forEach((li: any) => {
    li?.lines?.forEach((item: any) => {
      if (item?.variantId) allVariantIds.add(item.variantId);
    });
  });
  const variantMapQuery = useVariantsBatch(Array.from(allVariantIds), true);

  // 4) 사용자 맵
  const allCustomerIds = new Set<string>();
  listQuery.data?.data?.forEach((li: any) => {
    if (li?.customerId) allCustomerIds.add(li.customerId);
  });
  detailQueries.data?.forEach((d: any) => {
    if (d?.customerId) allCustomerIds.add(d.customerId);
  });
  const userIds = Array.from(allCustomerIds);

  // 배송지 이름과 회원 이름이 다른 주문이 흔해서, 주문 행에서 회원을 바로 식별할 수 있어야 한다.
  // 이미 돌던 조회(username/phone)와 «같은 응답»에 loginId·email 이 들어 있으므로 요청은 늘지 않는다.
  const userMapQuery = useQuery({
    queryKey: ['users', 'basic-map', [...userIds].sort().join(',')],
    enabled: userIds.length > 0,
    staleTime: 60 * 1000,
    queryFn: async () => {
      if (!userIds.length) return {} as Record<string, MemberInfo>;
      const results = await Promise.all(
        userIds.map(async (uid) => {
          try {
            const user = await customerApi.getCustomerById(uid);
            return [
              uid,
              {
                username: user.username ?? undefined,
                loginId: user.loginId ?? undefined,
                email: user.email ?? undefined,
                phone: user.profile?.phoneNumber ?? undefined,
              },
            ] as const;
          } catch {
            // 조회 실패는 «회원이 없다» 가 아니다 — 아이디를 지어내지 않고 비워 둔 채 넘긴다.
            return [uid, {} as MemberInfo] as const;
          }
        })
      );
      const map: Record<string, MemberInfo> = {};
      results.forEach(([id, info]) => (map[id] = info));
      return map;
    },
  });

  // 5) 변환 → flat per-line rows
  const transformedData = useMemo((): {
    items: OrderLineRow[];
    total: number;
  } => {
    if (!listQuery.data) return { items: [], total: 0 };

    // 페이지·검색을 바꾸는 동안 보이는 상세는 앞 조회의 값이라 메모를 고칠 근거가 아니다
    const detailsAreCurrent = !detailQueries.isPlaceholderData;
    const detailMap = new Map<string, any>();
    detailQueries.data?.forEach((d: any) => {
      if (d?.id) detailMap.set(d.id, d);
    });

    // useVariantsBatch 의 select 가 Map<variantId, BatchVariantInfo> 로 반환한다.
    const variantMap = variantMapQuery.data ?? new Map();
    const userMap = userMapQuery.data ?? {};

    const lineRows: OrderLineRow[] = [];

    listQuery.data.data.forEach((listItem: any) => {
      const detail = detailMap.get(listItem.id);
      const customerId = detail?.customerId ?? listItem.customerId;
      const userInfo = customerId ? userMap[customerId] : undefined;

      // 수령자 = 배송지에 적힌 이름. core 의 customer_name 도 사실 이 값이라 폴백으로 쓴다.
      const shippingAddress = detail?.shippingAddress;
      const receiverName =
        shippingAddress?.recipientName ?? detail?.customerName ?? undefined;
      // 주문자 = 주문한 «회원». 배송지 이름과 다른 경우가 흔하므로 회원 이름을 우선한다.
      // 비-로그인 외부채널 주문은 회원 자체가 없어 배송지 이름으로 되돌린다.
      const customerName = userInfo?.username ?? receiverName ?? '';
      const phone =
        shippingAddress?.phone ?? detail?.customerPhone ?? userInfo?.phone;

      const channelOrderId: string =
        listItem.channelOrderId ??
        detail?.channelOrderId ??
        String(listItem.id);
      const customerOrderNo = formatCustomerOrderNo(
        listItem.displayOrderNo ?? detail?.displayOrderNo,
        listItem.orderDate ?? listItem.createdAt,
        channelOrderId
      );

      const address = (() => {
        const sa = detail?.shippingAddress;
        if (!sa) return undefined;
        if (typeof sa === 'string') return sa;
        return `${sa.roadAddress ?? ''} ${sa.detailAddress ?? ''}`.trim();
      })();

      const addressParts =
        shippingAddress && typeof shippingAddress === 'object'
          ? {
              postalCode: shippingAddress.postalCode,
              roadAddress: shippingAddress.roadAddress,
              detailAddress: shippingAddress.detailAddress,
              deliveryNote: shippingAddress.deliveryNote,
            }
          : {};

      // 해외직구 주문만 채워짐 (shippingAddress JSON 안에 저장)
      const personalCustomsCode =
        shippingAddress && typeof shippingAddress === 'object'
          ? (shippingAddress.personalCustomsCode ??
            shippingAddress.customsCode ??
            undefined)
          : undefined;

      // 상세조회 실패/미도착 시 목록 응답의 lines 로 폴백한다.
      // (목록 엔드포인트가 이미 lines[productName/quantity/금액]을 반환함 → "상품 정보 없음" 방지)
      const lines: any[] = detail?.lines?.length
        ? detail.lines
        : (listItem.lines ?? []);

      // 목록·상세 둘 다 같은 값을 싣지만, 상세가 더 최신일 수 있어 상세를 우선한다.
      const shipmentPhase = toShipmentPhase(
        detail?.shipmentPhase ?? listItem.shipmentPhase
      );

      const orderLineCount = lines.length || 1;

      lines.forEach((line: any, idx: number) => {
        const variant = line.variantId
          ? variantMap.get(line.variantId)
          : undefined;
        const optionName = variant?.optionLabel ?? line.optionName;

        const isMatched = isOrderLineMatched(
          line,
          process.env.NEXT_PUBLIC_APP_STAGE
        );

        // 환불 상태 추출 (첫 번째 라인에서만 계산, 나머지는 공유)
        const {
          refundStatus,
          refundLinkId,
          refundEstimateAmount,
          manualReason,
          awaitingDecision: refundAwaitingDecision,
          needsBalanceReconciliation: refundNeedsBalanceReconciliation,
          lineIds: refundLineIds,
        } = idx === 0
          ? refundOfTimeline(detail?.businessTimeline ?? [])
          : {
              refundStatus: undefined,
              refundLinkId: undefined,
              refundEstimateAmount: undefined,
              manualReason: undefined,
              awaitingDecision: false,
              needsBalanceReconciliation: false,
              lineIds: undefined,
            };

        const walletIntentId: string | null | undefined =
          detail?.walletIntentId ?? listItem.walletIntentId ?? null;

        const row: OrderLineRow = {
          rowId: `${listItem.id}-${line.id ?? idx}`,
          rowSeq: 0, // 아래에서 재계산
          orderId: listItem.id,
          lineId: line.id ?? `${listItem.id}-line-${idx}`,
          lineIndex: idx + 1,
          orderLineCount,
          isFirstOfOrder: idx === 0,

          orderNo: customerOrderNo,
          channelOrderId,
          orderDate: listItem.orderDate ?? listItem.createdAt,
          channel: listItem.salesChannel ?? detail?.salesChannel ?? 'medusa',
          manualVendorName:
            listItem.manualVendorName ?? detail?.manualVendorName ?? undefined,
          cancelRequest: toCancelRequestView(detail?.cancelRequest),
          phone,
          customerName,
          receiverName,
          memberId: customerId ?? undefined,
          memberLoginId: userInfo?.loginId,
          memberName: userInfo?.username,
          memberEmail: userInfo?.email ?? detail?.customerEmail ?? undefined,
          address,
          ...addressParts,
          personalCustomsCode,
          totalAmount: detail?.totalAmount ?? listItem.totalAmount,
          shippingFee: detail?.shippingFee ?? listItem.shippingFee ?? 0,
          orderStatus: listItem.status,
          memo: detail?.memo,
          memoLoaded: detail != null && detailsAreCurrent,
          workLogs: detail?.workLogs ?? [],

          variantId: line.variantId,
          masterId: variant?.isActive === false ? undefined : variant?.masterId,
          productName:
            line.productName ?? variant?.masterName ?? line.variantId,
          optionName: optionName ?? undefined,
          optionState: variant
            ? 'known'
            : variantMapQuery.isLoading
              ? 'loading'
              : 'unknown',
          quantity: Number(line.quantity ?? 1),
          warehouseCancelPendingQty: Number(
            line.warehouseCancelPendingQty ?? 0
          ),
          fulfillmentOrderId: detail?.fulfillmentOrder?.id ?? undefined,
          unitPrice: line.unitPrice ?? undefined,
          totalPrice: line.totalPrice ?? undefined,
          // 주문 라인에는 이미지가 없어 PIM Variant(마스터 썸네일)에서 가져온다. (products-list 와 동일 소스)
          imageUrl: line.imageUrl ?? variant?.thumbnail ?? undefined,
          skuId: line.skuId,

          isMatched,
          isDirect: !!line.isDirect,

          shipmentPhase,
          digitalPhase: toDigitalLinePhase(line.digitalPhase),

          refundStatus,
          refundLinkId,
          refundEstimateAmount,
          manualReason,
          refundAwaitingDecision,
          refundNeedsBalanceReconciliation,
          refundLineIds,
          walletIntentId,

          // 전체 주문 라인들 추가
          lines: lines.map((l: any) => ({
            id: l.id,
            variantId: l.variantId,
            productName:
              l.productName ?? variantMap.get(l.variantId)?.masterName,
            optionName:
              variantMap.get(l.variantId)?.optionLabel ?? l.optionName,
            quantity: Number(l.quantity ?? 1),
            unitPrice: l.unitPrice,
            totalPrice: l.totalPrice,
            skuId: l.skuId,
          })),
        };
        lineRows.push(row);
      });

      // 라인이 없는 주문도 1행으로 표시
      if (lines.length === 0) {
        lineRows.push({
          rowId: `${listItem.id}-empty`,
          rowSeq: 0,
          orderId: listItem.id,
          lineId: `${listItem.id}-empty`,
          lineIndex: 1,
          orderLineCount: 1,
          isFirstOfOrder: true,
          orderNo: customerOrderNo,
          channelOrderId,
          orderDate: listItem.orderDate ?? listItem.createdAt,
          channel: listItem.salesChannel ?? 'medusa',
          manualVendorName: listItem.manualVendorName ?? undefined,
          cancelRequest: null,
          phone,
          customerName,
          receiverName,
          memberId: customerId ?? undefined,
          memberLoginId: userInfo?.loginId,
          memberName: userInfo?.username,
          memberEmail: userInfo?.email ?? detail?.customerEmail ?? undefined,
          address,
          ...addressParts,
          totalAmount: listItem.totalAmount,
          shippingFee: 0,
          orderStatus: listItem.status,
          memo: detail?.memo,
          memoLoaded: detail != null && detailsAreCurrent,
          workLogs: [],
          variantId: '',
          productName: '(상품 정보 없음)',
          quantity: 0,
          warehouseCancelPendingQty: 0,
          isMatched: false,
          isDirect: false,
          shipmentPhase: toShipmentPhase(
            detail?.shipmentPhase ?? listItem.shipmentPhase
          ),
          digitalPhase: null,
          walletIntentId:
            detail?.walletIntentId ?? listItem.walletIntentId ?? null,
          lines: [], // 빈 배열
        });
      }
    });

    // rowSeq: 최신순(내림차순) → top row = 전체 건수, bottom = 1
    const total = lineRows.length;
    lineRows.forEach((r, idx) => {
      r.rowSeq = total - idx;
    });

    return { items: lineRows, total };
  }, [
    listQuery.data,
    detailQueries.data,
    detailQueries.isPlaceholderData,
    variantMapQuery.data,
    variantMapQuery.isLoading,
    userMapQuery.data,
  ]);

  return {
    data: transformedData,
    // 필터 결과 전체 주문 수 / 상품 라인 수 / 페이지 수 (전 페이지 기준, 서버 집계)
    total: (listQuery.data as any)?.total ?? 0,
    lineTotal: (listQuery.data as any)?.lineTotal ?? 0,
    pageCount: (listQuery.data as any)?.totalPages ?? 0,
    // 최초 목록 로딩만 스켈레톤 대상 (페이지 재조회는 이전 데이터 유지하므로 제외)
    isInitialLoading: listQuery.isLoading,
    // 마지막으로 끝난 목록 조회가 실패했는지. 다시 시도하는 동안에도 실패 안내가 깜빡이지 않게 시각으로 본다.
    listFailed:
      listQuery.isError || listQuery.errorUpdatedAt > listQuery.dataUpdatedAt,
    listRetrying: listQuery.isFetching,
    // 지금 조건의 목록을 다 받았는지(앞 조건의 목록을 잠시 보여 주는 중이 아님)
    listSettled: !listQuery.isFetching && !listQuery.isPlaceholderData,
    refetchList: () => listQuery.refetch(),
    isLoading:
      listQuery.isLoading ||
      detailQueries.isLoading ||
      variantMapQuery.isLoading ||
      userMapQuery.isLoading,
    isFetching:
      listQuery.isFetching ||
      detailQueries.isFetching ||
      variantMapQuery.isFetching ||
      userMapQuery.isFetching,
    error:
      listQuery.error ||
      detailQueries.error ||
      variantMapQuery.error ||
      userMapQuery.error,
    refetch: () => {
      listQuery.refetch();
      detailQueries.refetch();
      variantMapQuery.refetch();
      userMapQuery.refetch();
    },
  };
}

// 하위 호환 - 모달 컴포넌트가 참조하는 타입 (as any 캐스팅으로 전달되므로 느슨하게 유지)

export type SalesOrderRow = any;
