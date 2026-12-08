'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useReadGate } from '@/features/main/read-gate';
import { isCustomError } from '@/lib/api/customError';
import {
  readStockHoldReasons,
  type StockHoldReasons,
} from '@/lib/api/domains/orders/stock-hold-reasons.client';
import type { StockHoldView } from '@/lib/types/dto/fulfillment';

type ReasonState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; value: StockHoldReasons }
  | { kind: 'error'; message: string };

function readErrorCopy(error: unknown): string {
  if (isCustomError(error)) {
    if (error.statusCode === 403) return '사유를 볼 권한이 없습니다.';
    if (error.statusCode === 503)
      return '감사 기록을 확인할 수 없어 사유를 표시하지 못했어요.';
    if (error.statusCode === 404)
      return '이 상자에서 선택한 출고주문을 확인할 수 없어요.';
  }

  return '사유를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
}

function reasonText(value: string | null | undefined): string {
  return value?.trim() || '기록된 사유가 없어요.';
}

export function StockHoldStatus({
  hold,
  shipmentId,
  fulfillmentOrderId,
}: {
  hold: StockHoldView | undefined;
  shipmentId?: string;
  fulfillmentOrderId?: string;
}) {
  const reasonGate = useReadGate(['fulfillment.hold_reason.read']);
  const orderGate = useReadGate(['fulfillment.order.read']);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ReasonState>({ kind: 'idle' });
  const request = useRef<AbortController | null>(null);
  const canRead =
    reasonGate.enabled &&
    orderGate.enabled &&
    Boolean(shipmentId && fulfillmentOrderId);

  const close = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setOpen(false);
    setState({ kind: 'idle' });
  }, []);

  useEffect(() => {
    return () => request.current?.abort();
  }, []);

  useEffect(() => {
    close();
  }, [shipmentId, fulfillmentOrderId, canRead, close]);

  async function reveal() {
    if (!canRead || !shipmentId || !fulfillmentOrderId) return;

    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    setState({ kind: 'loading' });

    try {
      const value = await readStockHoldReasons(
        shipmentId,
        fulfillmentOrderId,
        controller.signal
      );
      if (!controller.signal.aborted) setState({ kind: 'ready', value });
    } catch (error) {
      if (!controller.signal.aborted)
        setState({ kind: 'error', message: readErrorCopy(error) });
    }
  }

  if (!hold?.excluded && !hold?.shipHold) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {hold.excluded &&
        (canRead ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto bg-amber-50 px-2 py-1 text-xs text-amber-900"
            onClick={() => void reveal()}
          >
            배정 제외 · 사유 보기
          </Button>
        ) : (
          <span className="rounded bg-amber-50 px-2 py-1 text-amber-900">
            배정 제외
          </span>
        ))}
      {hold.shipHold &&
        (canRead ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto bg-sky-50 px-2 py-1 text-xs text-sky-900"
            onClick={() => void reveal()}
          >
            발송 보류 · 사유 보기
          </Button>
        ) : (
          <span className="rounded bg-sky-50 px-2 py-1 text-sky-900">
            발송 보류
          </span>
        ))}
      {canRead && (
        <Dialog open={open} onOpenChange={(next) => !next && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>선택한 출고주문의 보류 사유</DialogTitle>
            </DialogHeader>
            {state.kind === 'loading' && (
              <p role="status">사유를 확인하는 중…</p>
            )}
            {state.kind === 'error' && <p role="alert">{state.message}</p>}
            {state.kind === 'ready' && (
              <div className="space-y-3 text-sm">
                {hold.excluded && (
                  <section>
                    <h3 className="font-medium">배정 제외</h3>
                    {state.value.items.length === 0 ? (
                      <p>기록된 사유가 없어요.</p>
                    ) : (
                      <ul>
                        {state.value.items.map((item, index) => (
                          <li key={item.id}>
                            항목 {index + 1}: {reasonText(item.excludedReason)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
                {hold.shipHold && (
                  <section>
                    <h3 className="font-medium">발송 보류</h3>
                    <p>{reasonText(state.value.order.holdReason)}</p>
                  </section>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
