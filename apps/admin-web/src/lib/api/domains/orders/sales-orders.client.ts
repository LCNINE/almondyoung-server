'use client';

// src/lib/api/domains/orders/sales-orders.client.ts
// Sales Orders API 클라이언트

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import type { RefundWait } from './refund-wait.shape';
import type {
  AdminCancelResponse,
  CancelRequestView,
} from './cancel-request.shape';
import type {
  CancelSalesOrderDto,
  CancelSalesOrderResponseDto,
  ConfirmSalesOrderResponseDto,
  CreateBusinessLinkDto,
  CreateSalesOrderDto,
  CreateSalesOrderResponseDto,
  MergeSalesOrdersDto,
  MergeSalesOrdersResponseDto,
  OrderStatsDto,
  DailyOrderStatusDto,
  SalesOrderDto,
  SalesOrderBusinessTimelineItemDto,
  SalesOrderShipmentOperationsDto,
  SalesOrdersQuery,
  SalesOrdersResponseDto,
  UpdateSalesOrderDto,
  UpdateSalesOrderResponseDto,
} from '../../../types/dto/orders';
import { parsePiiHeaders } from '@/lib/pii/pii-notices';
import { client } from '../../client';

// 쿼리 파라미터를 URL에 추가하는 헬퍼 함수
const buildQueryString = (params: Record<string, unknown>): string => {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      searchParams.append(key, String(value));
    }
  });
  const queryString = searchParams.toString();

  return queryString ? `?${queryString}` : '';
};

export const salesOrders = {
  // 판매 주문 생성
  createSalesOrder: async (
    data: CreateSalesOrderDto
  ): Promise<CreateSalesOrderResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders`,
      data
    );
    return response.data;
  },

  // 판매 주문 목록 조회
  getSalesOrders: async (
    query: SalesOrdersQuery
  ): Promise<SalesOrdersResponseDto> => {
    const queryString = buildQueryString({
      ...query,
      channels: query.channels?.join(',') || undefined,
    });
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders${queryString}`
    );
    return response.data;
  },

  // CS 검색어(연락처·송장 등)를 URL이나 브라우저 기록에 남기지 않는다.
  searchSalesOrders: async (
    query: SalesOrdersQuery
  ): Promise<SalesOrdersResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/search`,
      query
    );

    return response.data;
  },

  csCaseCounts: async (
    salesOrderIds: string[]
  ): Promise<{ counts: Record<string, number> }> => {
    const response = await client.post<{ counts: Record<string, number> }>(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/cs-case-counts`,
      { salesOrderIds }
    );

    return response.data;
  },

  // 판매 주문 수정
  updateSalesOrder: async (
    id: string,
    data: UpdateSalesOrderDto
  ): Promise<UpdateSalesOrderResponseDto> => {
    const response = await client.patch(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}`,
      data
    );
    return response.data;
  },

  // 판매 주문 상세 조회
  getSalesOrder: async (id: string): Promise<SalesOrderDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}`
    );
    return response.data;
  },

  /** 값을 다른 주문에 옮겨 적을 때 쓴다. 가려진 응답이면 masked */
  getSalesOrderForCopy: async (
    id: string
  ): Promise<{ order: SalesOrderDto; masked: boolean }> => {
    const response = await client.get<SalesOrderDto>(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}`
    );
    const masked = parsePiiHeaders((name) => {
      const value: unknown = response.headers[name];

      return typeof value === 'string' ? value : undefined;
    });

    return { order: response.data, masked: masked !== null };
  },

  // 판매 주문 확정
  confirmSalesOrder: async (
    id: string
  ): Promise<ConfirmSalesOrderResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/confirm`
    );
    return response.data;
  },

  // 판매 주문 취소
  cancelSalesOrder: async (
    id: string,
    body?: CancelSalesOrderDto
  ): Promise<CancelSalesOrderResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/cancel`,
      body
    );
    return response.data;
  },

  // 무통장 환불 승인 전 확인 — 인쇄 상품이 있는 주문이면 409 로 실패하고 승인하지 않는다(부분 취소로 처리)
  printGateByIntent: async (walletIntentId: string): Promise<{ ok: true }> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/print-gate-by-intent`,
      { walletIntentId }
    );
    return response.data;
  },

  // 결제의 주문에 와우프레스로 제작이 접수된 인쇄 줄이 있는가 — 결제 상세의 환불·결제취소 제한 판단
  printStatusByIntent: async (
    walletIntentId: string
  ): Promise<{
    hasActivePrint: boolean;
    channelOrderId: string | null;
    salesOrderId?: string | null;
  }> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/print-status-by-intent/${encodeURIComponent(walletIntentId)}`
    );
    return response.data;
  },

  // 환불 완료된 결제의 주문 취소 (재환불 없음) — 무통장 환불신청 승인 후 호출
  cancelSalesOrderByIntent: async (
    intentId: string,
    body?: { reasonCode?: string; amount?: number }
  ): Promise<{ status: string; skipped?: string; requestId?: string }> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/cancel-by-intent`,
      { intentId, ...body }
    );
    return response.data;
  },

  // 전액 환불을 보내기 «전»에 출고를 멈추고, 환불이 끝나면 주문을 취소하도록 남긴다. 멈출 주문이 없으면 null
  startRefundWait: async (intentId: string): Promise<RefundWait | null> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/refund-waits`,
      { intentId }
    );
    return response.data.wait;
  },

  refundWait: async (intentId: string): Promise<RefundWait | null> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/refund-waits/by-intent/${encodeURIComponent(intentId)}`
    );
    return response.data.wait;
  },

  checkRefundWait: async (intentId: string): Promise<RefundWait | null> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/refund-waits/by-intent/${encodeURIComponent(intentId)}/check`
    );
    return response.data.wait;
  },

  releaseRefundWait: async (intentId: string): Promise<RefundWait | null> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/refund-waits/by-intent/${encodeURIComponent(intentId)}/release`
    );
    return response.data.wait;
  },

  // 관리자 주문 취소. core 정산 주문은 «환불 결정 대기»만 남기고 Wallet 을 부르지 않는다 — 환불은 주문내역에서 따로 결정한다(D2)
  adminCancelSalesOrder: async (
    id: string,
    body?: CancelSalesOrderDto,
    idempotencyKey: string = crypto.randomUUID()
  ): Promise<AdminCancelResponse> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/${encodeURIComponent(id)}/cancel`,
      body,
      { headers: { 'Idempotency-Key': idempotencyKey } }
    );
    return response.data;
  },

  // 채널 취소 정산 조치(#1016 36번 재설계) — 정산 중 요청(settling)만
  // alreadyRefundedAmount: 채널이 «이미 환불한 금액»을 물은 부분취소만(#1016 37번)
  retryCancelSettlement: async (
    id: string,
    requestId: string,
    alreadyRefundedAmount?: number
  ): Promise<CancelRequestView> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/cancel-request/${encodeURIComponent(requestId)}/retry`,
      alreadyRefundedAmount !== undefined ? { alreadyRefundedAmount } : {}
    );
    return response.data;
  },
  manualRefundCancelSettlement: async (
    id: string,
    requestId: string
  ): Promise<CancelRequestView> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/cancel-request/${encodeURIComponent(requestId)}/manual-refund`,
      {}
    );
    return response.data;
  },

  // 취소 주문 환불 재시도
  adminRetryRefund: async (id: string): Promise<{ refundStatus: string }> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/${encodeURIComponent(id)}/retry-refund`,
      {}
    );
    return response.data;
  },

  // 수동 환불 완료 확인 (PG/은행에서 이미 환불된 사실을 운영자가 내부 상태로 기록)
  adminManualRefundComplete: async (
    id: string,
    adminNote?: string,
    refundLinkId?: string
  ): Promise<{ refundStatus: string; completionType: string }> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/${encodeURIComponent(id)}/manual-refund-complete`,
      { adminNote, refundLinkId }
    );
    return response.data;
  },

  // 환불 안 함 결정 (환불 결정 대기 건을 닫는다)
  adminWaiveRefund: async (
    id: string,
    adminNote?: string,
    refundLinkId?: string
  ): Promise<{ refundStatus: 'waived' }> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/${encodeURIComponent(id)}/refund-waive`,
      { adminNote, refundLinkId }
    );
    return response.data;
  },

  getSalesOrderShipmentOperations: async (
    id: string
  ): Promise<SalesOrderShipmentOperationsDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/shipment-operations`
    );
    return response.data;
  },

  createBusinessLink: async (
    id: string,
    data: CreateBusinessLinkDto
  ): Promise<SalesOrderBusinessTimelineItemDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(id)}/business-links`,
      data
    );
    return response.data;
  },

  // 주문 현황 통계
  getDailyStatusStats: async (
    from: string,
    to: string
  ): Promise<DailyOrderStatusDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/stats/daily?${new URLSearchParams({ from, to })}`
    );
    return response.data;
  },

  getStats: async (): Promise<OrderStatsDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/stats`
    );
    return response.data;
  },

  // 주문 병합 처리
  mergeSalesOrders: async (
    data: MergeSalesOrdersDto
  ): Promise<MergeSalesOrdersResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/merge`,
      data
    );
    return response.data;
  },
};
