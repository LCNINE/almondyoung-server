import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { WAITING_ORDERS_KEY } from './waitingOrders';
import { READY_SHIPMENTS_KEY } from './readyShipments';
import type { WithSummary } from '../../core/operations/pendingWork';
import type {
  CancelInboundInput,
  CancelPurchaseOrderReceiptInput,
  CancelPurchaseOrderReceiptResult,
  PutawayInput,
  CancelPutawayInput,
  InspectPurchaseOrderInput,
  InspectPurchaseOrderResult,
  ReceivePurchaseOrderInput,
  ReceivePurchaseOrderResult,
  SimpleInboundInput,
  SimpleInboundResult,
} from './types';

/**
 * 다섯 뮤테이션 모두 원장을 움직인다. 예정 잔여·로케이션 내용물·SKU 재고가 전부
 * 어긋나므로 한 곳에 묶어 부른다.
 */
function invalidateAfterLedgerWrite(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ['inbound-receipts'] });
  void qc.invalidateQueries({ queryKey: ['expected-arrivals'] });
  void qc.invalidateQueries({ queryKey: ['location-contents'] });
  void qc.invalidateQueries({ queryKey: ['sku-warehouse-stock'] });
  void qc.invalidateQueries({ queryKey: ['sku-stock-summary'] });
  // 적치를 건너뛴 라인은 큐에 나타나야 하고, 큐에서 적치한 라인은 사라져야 한다.
  // 한쪽만 갱신하면 두 화면이 서로 다른 사실을 말한다.
  void qc.invalidateQueries({ queryKey: ['putaway-pending'] });
  void qc.invalidateQueries({ queryKey: ['putaway-today'] });
  void qc.invalidateQueries({ queryKey: [WAITING_ORDERS_KEY] });
  void qc.invalidateQueries({ queryKey: [READY_SHIPMENTS_KEY] });
}

/**
 * POST /purchase-orders/:poId/receipts — 발주 라인 기반 실입고.
 * 서버도 발주 잔여 초과를 거절하며, 화면은 작업자가 제출하기 전에 상한을 알린다.
 *
 * onSettled 인 이유: 서버가 커밋한 뒤 응답만 유실되면 onSuccess 는 영영 안
 * 불린다. 그 상태로 예정 목록에 돌아오면 이미 입고된 수량이 잔여로 남아 보이고
 * 작업자가 한 번 더 찍는다.
 */
export function useReceivePurchaseOrder() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      poId,
      summary,
      ...input
    }: WithSummary<ReceivePurchaseOrderInput>) =>
      api.request<ReceivePurchaseOrderResult>({
        method: 'POST',
        path: `/purchase-orders/${poId}/receipts`,
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /purchase-orders/:poId/inspections — 센 수량과 차이 사유를 한 번에 확정한다. */
export function useInspectPurchaseOrder() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      poId,
      summary,
      ...input
    }: WithSummary<InspectPurchaseOrderInput>) =>
      api.request<InspectPurchaseOrderResult>({
        method: 'POST',
        path: `/purchase-orders/${poId}/inspections`,
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /purchase-orders/receipt-lines/:receiptLineId/cancel — 발주 입고 라인 취소. */
export function useCancelPurchaseOrderReceipt() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      receiptLineId,
      idempotencyKey,
      summary,
    }: WithSummary<CancelPurchaseOrderReceiptInput>) =>
      api.request<CancelPurchaseOrderReceiptResult>({
        method: 'POST',
        path: `/purchase-orders/receipt-lines/${receiptLineId}/cancel`,
        body: { idempotencyKey },
        idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /inbound/simple — 다건 즉시 입고. 로케이션은 항상 입고기본존이다. */
export function useSimpleInbound() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ summary, ...input }: WithSummary<SimpleInboundInput>) =>
      api.request<SimpleInboundResult>({
        method: 'POST',
        path: '/inbound/simple',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /inbound/putaway — 입고기본존에서 목적지로 즉시 이동. lineId 기준. */
export function usePutaway() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ summary, ...input }: WithSummary<PutawayInput>) =>
      api.request<{ success: boolean; usualShelfSet?: boolean }>({
        method: 'POST',
        path: '/inbound/putaway',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /inbound/putaway/cancel — 오늘 한 적치를 통째로 되돌려 적치 대기로 돌린다. */
export function useCancelPutaway() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ summary, ...input }: WithSummary<CancelPutawayInput>) =>
      api.request<{ success: boolean }>({
        method: 'POST',
        path: '/inbound/putaway/cancel',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/**
 * POST /inbound/cancel — 직전 입고 되돌리기.
 * 서버 제약: 전량만·적치 전에만. 화면은 상태 조회가 허락할 때만 버튼을 켠다.
 */
export function useCancelInbound() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ summary, ...input }: WithSummary<CancelInboundInput>) =>
      api.request<{ success: boolean }>({
        method: 'POST',
        path: '/inbound/cancel',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}
