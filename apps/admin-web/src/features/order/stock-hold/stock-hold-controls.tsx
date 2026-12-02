'use client';

import { useRef, useState } from 'react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { parseServerError } from '@/lib/api/server-error';
import { useCancelStockHold } from '@/lib/services/orders/mutations';
import type { StockHoldView } from '@/lib/types/dto/fulfillment';

type HoldKind = 'allocation-exclude' | 'ship-hold';
type Request = { reason: string; idempotencyKey: string };

export function StockHoldControls({
  shipmentId,
  status,
  hold,
}: {
  shipmentId: string;
  status: string;
  hold: StockHoldView | undefined;
}) {
  if (!hold?.excluded && !hold?.shipHold) return null;

  return <HoldControls shipmentId={shipmentId} status={status} hold={hold} />;
}

function HoldControls({
  shipmentId,
  status,
  hold,
}: {
  shipmentId: string;
  status: string;
  hold: StockHoldView;
}) {
  const [kind, setKind] = useState<HoldKind | null>(null);
  const [reason, setReason] = useState('');
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<Request | null>(null);
  const submittingRef = useRef(false);
  const cancel = useCancelStockHold();

  const clear = () => {
    setKind(null);
    setReason('');
    setRequest(null);
    setError(null);
    requestRef.current = null;
  };

  const close = () => {
    if (submittingRef.current) return;
    clear();
  };

  const submit = async () => {
    if (!kind || !reason.trim() || submittingRef.current) return;

    submittingRef.current = true;
    const command = requestRef.current ?? {
      reason: reason.trim(),
      idempotencyKey: crypto.randomUUID(),
    };
    requestRef.current = command;
    setRequest(command);
    setError(null);

    try {
      await cancel.mutateAsync({ shipmentId, kind, ...command });
      clear();
    } catch (caught) {
      setError(parseServerError(caught).message);
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {hold.excluded && (
        <span className="rounded bg-amber-50 px-2 py-1 text-amber-900">
          배정 제외{hold.excluded.reason ? ` · ${hold.excluded.reason}` : ''}
        </span>
      )}
      {hold.shipHold && (
        <span className="rounded bg-sky-50 px-2 py-1 text-sky-900">
          발송 보류 · {hold.shipHold.until.slice(0, 10)} 해제
          {hold.shipHold.reason ? ` · ${hold.shipHold.reason}` : ''}
        </span>
      )}
      <Can run={useCancelStockHold}>
        {hold.excluded && status === 'draft' && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setKind('allocation-exclude')}
          >
            배정 제외 해제
          </Button>
        )}
        {hold.shipHold && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setKind('ship-hold')}
          >
            발송 보류 해제
          </Button>
        )}
      </Can>
      <Dialog open={kind !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {kind === 'allocation-exclude'
                ? '배정 제외 해제'
                : '발송 보류 해제'}
            </DialogTitle>
          </DialogHeader>
          <label className="space-y-2 text-sm">
            <span>해제 사유</span>
            <Textarea
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setRequest(null);
                setError(null);
                requestRef.current = null;
              }}
              disabled={cancel.isPending}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={close}
              disabled={cancel.isPending}
            >
              취소
            </Button>
            <Button
              onClick={() => void submit()}
              disabled={!reason.trim() || cancel.isPending}
            >
              {request ? '같은 요청 다시 보내기' : '해제'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
