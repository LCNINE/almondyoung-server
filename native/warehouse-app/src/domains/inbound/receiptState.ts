import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useIsAuthenticated, useSession } from '../../app/session-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { ApiError } from '../../core/data/httpClient';
import {
  useWorkRuntime,
  type WorkRuntime,
} from '../../core/operations/OperationContext';
import type { ReceiptSource } from './types';

export const receiptActionBlockReasons = [
  'CANCELED',
  'ALREADY_PUTAWAY',
  'RETURN_EXISTS',
  'NOT_TODAY',
  'NOT_STAGING_ORIGIN',
  'ORIGIN_STOCK_INCONSISTENT',
  'MISSING_ORIGIN_OR_EVENT',
  'NOTHING_PENDING',
] as const;
export type ReceiptActionBlockReason =
  (typeof receiptActionBlockReasons)[number];
export interface ReceiptCancelReservations {
  /** 취소하면 예약을 놓고 다시 재고를 기다리게 되는 주문 */
  orderCount: number;
  quantity: number;
  /** 남은 수량을 모두 취소할 때 모자라는 수량. 옛 서버에서는 0 보다 크면 취소할 수 없다 */
  missingQty: number;
  /** 이미 출고 준비에 들어가 예약을 놓지 못하는 주문 */
  heldBy: Array<{ orderNo: string | null; quantity: number }>;
}
export interface ReceiptLineState {
  lineId: string;
  receiptId: string;
  warehouseId: string;
  source: ReceiptSource;
  receiptStatus: 'posted' | 'voided';
  skuId: string;
  skuCode: string;
  skuName: string;
  originLocationId: string | null;
  originLocationCode: string | null;
  quantity: number;
  putawayFromOriginQty: number;
  canceledQty: number;
  returnedQty: number;
  pendingQty: number;
  canPutaway: boolean;
  putawayBlockReason: ReceiptActionBlockReason | null;
  canCancel: boolean;
  cancelBlockReason: ReceiptActionBlockReason | null;
  /** 지금 취소할 수 있는 수량. 주문이 잡은 수량을 뺀 값이고, 옛 서버는 보내지 않는다. */
  cancelableQty?: number;
  // 단건 상태에만 오고, 옛 서버는 보내지 않는다.
  cancelReservations?: ReceiptCancelReservations | null;
  usualLocationId?: string | null;
  usualLocationCode?: string | null;
  canRememberUsual?: boolean;
}
export class ReceiptStateError extends Error {}
export function validateReceiptLineState(
  value: unknown,
  lineId: string,
  warehouseId: string
): asserts value is ReceiptLineState {
  const row = value as Record<string, unknown> | null;
  const text = (v: unknown) => typeof v === 'string' && v.length > 0;
  const integer = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v);
  const policy = (allowed: unknown, reason: unknown) =>
    typeof allowed === 'boolean' &&
    (allowed
      ? reason === null
      : receiptActionBlockReasons.includes(reason as ReceiptActionBlockReason));
  if (
    !row ||
    typeof row !== 'object' ||
    Array.isArray(row) ||
    row.lineId !== lineId ||
    row.warehouseId !== warehouseId ||
    ![
      row.lineId,
      row.receiptId,
      row.warehouseId,
      row.skuId,
      row.skuCode,
      row.skuName,
    ].every(text) ||
    (row.source !== 'direct' &&
      row.source !== 'purchase_order' &&
      row.source !== 'inbound_shipment') ||
    (row.receiptStatus !== 'posted' && row.receiptStatus !== 'voided') ||
    !(row.originLocationId === null || text(row.originLocationId)) ||
    !(row.originLocationCode === null || text(row.originLocationCode)) ||
    ![
      row.quantity,
      row.putawayFromOriginQty,
      row.canceledQty,
      row.returnedQty,
      row.pendingQty,
    ].every(integer) ||
    !policy(row.canPutaway, row.putawayBlockReason) ||
    !policy(row.canCancel, row.cancelBlockReason) ||
    !(
      row.cancelableQty === undefined ||
      (integer(row.cancelableQty) && Number(row.cancelableQty) >= 0)
    )
  )
    throw new ReceiptStateError(
      '입고 상태를 확인할 수 없어요. 연결과 업데이트를 확인한 뒤 다시 확인해 주세요.'
    );
}
export const receiptLineStatePath = (lineId: string, warehouseId: string) =>
  `/inbound/lines/${encodeURIComponent(lineId)}/state?warehouseId=${encodeURIComponent(warehouseId)}`;
/** 서버는 줄이 다른 창고에 있으면 요구 권한 없이 403 을 준다. 권한 부족이면 요구 권한이 온다. */
export const isReceiptMoved = (error: unknown) =>
  error instanceof ApiError &&
  error.status === 403 &&
  !error.requiredPermissions?.length;
export const receiptLineStateKey = (
  scope: string,
  warehouseId: string,
  lineId: string
) => ['inbound-receipt-state', scope, warehouseId, lineId] as const;

type ReadOptions = {
  expectedSource?: ReceiptLineState['source'];
  beforeRead?: (runtime: WorkRuntime, reconcile: boolean) => Promise<void>;
};
const obsolete = () =>
  new ReceiptStateError(
    '입고 대상이나 작업 상태가 바뀌었어요. 다시 확인해 주세요.'
  );

/** Only a fresh, scoped response can authorize a caller awaiting refresh(). */
export function useReceiptLineState(
  lineId: string | null,
  warehouseId: string | null,
  options: ReadOptions = {}
) {
  const api = useApiClient();
  const runtime = useWorkRuntime();
  const session = useSession();
  const authed = useIsAuthenticated();
  const qc = useQueryClient();
  const { expectedSource, beforeRead } = options;
  const identity = JSON.stringify([lineId, warehouseId, expectedSource]);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const generation = useRef(0);
  const active = useRef(false);
  const phase = useRef<'idle' | 'preparing' | 'reading'>('idle');
  const cacheKey = useRef<ReturnType<typeof receiptLineStateKey> | null>(null);
  const [view, setView] = useState<{
    identity: string;
    state: ReceiptLineState | null;
    error: Error | null;
  }>({ identity, state: null, error: null });
  const load = useCallback(
    async (reconcile: boolean): Promise<ReceiptLineState> => {
      // A retained handler for a previous selection must not claim ownership
      // of the current target's generation, view, or preparation phase.
      if (!active.current || identityRef.current !== identity) throw obsolete();
      const request = ++generation.current;
      const live = () =>
        active.current &&
        generation.current === request &&
        identityRef.current === identity;
      phase.current = 'preparing';
      setView({ identity, state: null, error: null });
      try {
        if (!runtime || !session.isAuthenticated())
          throw new ReceiptStateError('로그인을 다시 확인해 주세요.');
        if (!lineId || !warehouseId)
          throw new ReceiptStateError('입고 건과 창고를 선택해 주세요.');
        const scope = await runtime.getScope();
        if (!live()) throw obsolete();
        await beforeRead?.(runtime, reconcile);
        if (!live()) throw obsolete();
        phase.current = 'reading';
        // A concurrent command may have started during capability lookup. Once
        // preparation ends, notifications supersede us even during this check.
        if (beforeRead && (await runtime.store.pending(scope)).length > 0)
          throw new ReceiptStateError(
            '처리 여부를 아직 확인하지 못했어요. 처리 내역을 다시 확인해 주세요.'
          );
        if (
          !live() ||
          !session.isAuthenticated() ||
          (await runtime.getScope()) !== scope
        )
          throw obsolete();
        if (!live()) throw obsolete();
        const key = receiptLineStateKey(scope, warehouseId, lineId);
        cacheKey.current = key;
        const value = await api.request<unknown>({
          path: receiptLineStatePath(lineId, warehouseId),
        });
        validateReceiptLineState(value, lineId, warehouseId);
        if (expectedSource && value.source !== expectedSource)
          throw new ReceiptStateError(
            '입고 구분이 바뀌었어요. 입고내역에서 다시 선택해 주세요.'
          );
        if (!live()) throw obsolete();
        // begin() is durable before the runner emits its first notification.
        // A GET can finish in that interval, so notifications alone are not
        // enough to authorize another action.
        if (beforeRead && (await runtime.store.pending(scope)).length > 0)
          throw new ReceiptStateError(
            '처리 여부를 아직 확인하지 못했어요. 처리 내역을 다시 확인해 주세요.'
          );
        if (
          !live() ||
          !session.isAuthenticated() ||
          (await runtime.getScope()) !== scope
        )
          throw obsolete();
        if (!live()) throw obsolete();
        qc.setQueryData(key, value);
        setView({ identity, state: value, error: null });
        return value;
      } catch (failure) {
        const error =
          failure instanceof Error
            ? failure
            : new ReceiptStateError('입고 상태를 다시 확인해 주세요.');
        if (live()) setView({ identity, state: null, error });
        throw error;
      } finally {
        if (live()) phase.current = 'idle';
      }
    },
    [
      api,
      runtime,
      session,
      qc,
      identity,
      lineId,
      warehouseId,
      expectedSource,
      beforeRead,
    ]
  );
  useEffect(() => {
    // Keep the stable ref object, not its counter: cleanup must invalidate
    // every request started during this subscription, including later refreshes.
    const requestGeneration = generation;
    active.current = true;
    const start = (reconcile: boolean) => {
      if (lineId && warehouseId) void load(reconcile).catch(() => {});
    };
    const unsubscribeSession = session.subscribe(() => {
      ++requestGeneration.current;
      setView({ identity, state: null, error: null });
      start(true);
    });
    const unsubscribeOperations = runtime?.runner.subscribe(() => {
      if (cacheKey.current)
        void qc.invalidateQueries({
          queryKey: cacheKey.current,
          exact: true,
          refetchType: 'none',
        });
      // retryPending emits even for an empty queue. Preparation checks the queue
      // again before GET, so its own notifications cannot supersede its promise.
      if (phase.current === 'preparing') return;
      start(false);
    });
    start(true);
    return () => {
      active.current = false;
      ++requestGeneration.current;
      unsubscribeSession();
      unsubscribeOperations?.();
    };
  }, [load, runtime, session, qc, lineId, warehouseId, identity]);
  const visible = view.identity === identity && authed;
  return {
    state: visible ? view.state : null,
    ready: visible && view.state !== null,
    error: visible ? view.error : null,
    refresh: useCallback(() => load(true), [load]),
  };
}
