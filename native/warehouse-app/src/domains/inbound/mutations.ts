import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { NetworkMode, QueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { WAITING_ORDERS_KEY } from './waitingOrders';
import { READY_SHIPMENTS_KEY } from './readyShipments';
import type { WithSummary } from '../../core/operations/pendingWork';
import type {
  CancelInboundInput,
  CancelPurchaseOrderReceiptInput,
  CancelPurchaseOrderReceiptResult,
  PutawayBatchInput,
  PutawayBatchResult,
  PutawayInput,
  CancelPutawayInput,
  UndoPutawayInput,
  InspectPurchaseOrderInput,
  InspectPurchaseOrderResult,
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
  void qc.invalidateQueries({ queryKey: ['warehouse-shelves'] });
  void qc.invalidateQueries({ queryKey: ['location-history'] });
  void qc.invalidateQueries({ queryKey: ['sku-warehouse-stock'] });
  void qc.invalidateQueries({ queryKey: ['sku-stock-summary'] });
  // 적치를 건너뛴 라인은 큐에 나타나야 하고, 큐에서 적치한 라인은 사라져야 한다.
  // 한쪽만 갱신하면 두 화면이 서로 다른 사실을 말한다.
  void qc.invalidateQueries({ queryKey: ['putaway-pending'] });
  void qc.invalidateQueries({ queryKey: ['putaway-today'] });
  void qc.invalidateQueries({ queryKey: [WAITING_ORDERS_KEY] });
  void qc.invalidateQueries({ queryKey: [READY_SHIPMENTS_KEY] });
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
      quantity,
      expectedWarehouseId,
      idempotencyKey,
      summary,
    }: WithSummary<CancelPurchaseOrderReceiptInput>) =>
      api.request<CancelPurchaseOrderReceiptResult>({
        method: 'POST',
        path: `/purchase-orders/receipt-lines/${receiptLineId}/cancel`,
        body: { quantity, expectedWarehouseId, idempotencyKey },
        idempotencyKey,
        summary,
      }),
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /inbound/simple — 다건 즉시 입고. 품목에 선반이 없으면 입고기본존에 들어간다. */
export function useSimpleInbound(networkMode?: NetworkMode) {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    ...(networkMode && { networkMode }),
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
    mutationFn: async ({ summary, ...input }: WithSummary<PutawayInput>) => {
      const result = await api.request<{
        success: boolean;
        usualShelfSet?: boolean;
        workLogId?: string;
      }>({
        method: 'POST',
        path: '/inbound/putaway',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      });

      return { ...result, receivedAt: Date.now() };
    },
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/** POST /inbound/putaway/batch — 같은 상품의 입고 줄들을 한 선반에 모두 넣거나 모두 안 넣는다. */
export function usePutawayBatch() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: async ({
      summary,
      ...input
    }: WithSummary<PutawayBatchInput>) => {
      const result = await api.request<PutawayBatchResult>({
        method: 'POST',
        path: '/inbound/putaway/batch',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      });

      return { ...result, receivedAt: Date.now() };
    },
    onSettled: () => {
      invalidateAfterLedgerWrite(qc);
      void qc.invalidateQueries({ queryKey: ['stock-groups'] });
      void qc.invalidateQueries({ queryKey: ['label-queue'] });
    },
  });
}

/** POST /inbound/putaway/undo — 묶음 적치와 그때 옮긴 상품, 바꾼 정해진 선반을 한 번에 되돌린다. */
export function useUndoPutaway() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: ({ summary, ...input }: WithSummary<UndoPutawayInput>) =>
      api.request<{ success: boolean }>({
        method: 'POST',
        path: '/inbound/putaway/undo',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    onSettled: () => {
      invalidateAfterLedgerWrite(qc);
      void qc.invalidateQueries({ queryKey: ['stock-groups'] });
      void qc.invalidateQueries({ queryKey: ['label-queue'] });
    },
  });
}

/** POST /inbound/putaway/cancel — 오늘 한 적치를 통째로 되돌려 적치 대기로 돌린다. */
export function useCancelPutaway() {
  const api = useApiClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      summary,
      ...input
    }: WithSummary<CancelPutawayInput>) => {
      const result = await api.request<{ success: boolean }>({
        method: 'POST',
        path: '/inbound/putaway/cancel',
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      });

      return { ...result, receivedAt: Date.now() };
    },
    onSettled: () => invalidateAfterLedgerWrite(qc),
  });
}

/**
 * POST /inbound/cancel — 입고존에 남은 수량만큼 입고 되돌리기.
 * 화면은 상태 조회가 알려 준 한도 안에서만 버튼을 켠다.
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
