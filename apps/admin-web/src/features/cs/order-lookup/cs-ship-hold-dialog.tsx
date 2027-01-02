'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useShipHold } from '@/lib/services/orders/mutations';
import { useCanRun } from '@/hooks/use-permission';
import { useCreateCsIntake } from '@/lib/services/cs-intakes/mutations';
import { parseServerError } from '@/lib/api/server-error';
import {
  readCsShipHoldScope,
  type CsShipHoldScope,
} from './cs-ship-hold-scope';

type Sent = {
  shipmentId: string;
  release: boolean;
  reason: string;
  until?: string;
  idempotencyKey: string;
  reasonKind?: 'standard' | 'order_edit' | 'other';
};

const kstTomorrow = () =>
  new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Seoul',
  });

function refusal(error: unknown): string {
  const parsed = parseServerError(error);
  if (parsed.code === 'SHIP_HOLD_NOT_SET')
    return '이미 풀린 보류입니다. 현재 상태를 다시 확인했어요.';
  if (parsed.code === 'SHIP_HOLD_ALREADY_ACTIVE')
    return '이미 보류 중입니다. 현재 상태를 다시 확인해 주세요.';
  if (parsed.code === 'STOCK_HOLD_BLOCKED') {
    return parsed.message;
  }
  return parsed.message;
}

function sameHoldState(left: CsShipHoldScope, right: CsShipHoldScope): boolean {
  if (left.holds.length !== right.holds.length) return false;

  const rightById = new Map(
    right.holds.map((order) => [order.id, order.holdUntil])
  );
  return left.holds.every(
    (order) =>
      rightById.has(order.id) && rightById.get(order.id) === order.holdUntil
  );
}

function holdUntilText(scope: CsShipHoldScope): string {
  const dates = [...new Set(scope.holds.map((order) => order.holdUntil))];
  if (dates.length !== 1 || dates[0] === null) return '출고주문마다 다름';

  const date = new Date(dates[0]);
  if (date.getUTCFullYear() === 9999) return '무기한';

  return `${date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })} 0시까지`;
}

export function CsShipHoldDialog({
  shipmentId,
  orderId,
  orderNo,
  onClose,
  onDone,
  onReadinessChanged,
  onStartIntake,
  onUnsettledChange,
}: {
  shipmentId: string;
  orderId: string;
  orderNo?: string;
  onClose: () => void;
  onDone: () => void | Promise<void>;
  onReadinessChanged?: () => void;
  onStartIntake?: (reason: 'standard' | 'order_edit' | 'other') => void;
  onUnsettledChange?: (unsettled: boolean) => void;
}) {
  const command = useShipHold();
  const canRunHold = useCanRun(useShipHold);
  const canCreateIntake = useCanRun(useCreateCsIntake);
  const [scope, setScope] = useState<CsShipHoldScope | null>(null);
  const [loading, setLoading] = useState(true);
  const [scopeError, setScopeError] = useState('');
  const [kind, setKind] = useState<'indefinite' | 'date'>('indefinite');
  const [until, setUntil] = useState(kstTomorrow);
  const [reasonKind, setReasonKind] = useState<
    'standard' | 'order_edit' | 'other'
  >('standard');
  const [memo, setMemo] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState('');
  const [completed, setCompleted] = useState(false);
  const [completedReason, setCompletedReason] = useState<
    'standard' | 'order_edit' | 'other' | null
  >(null);
  const submitting = useRef(false);

  useEffect(() => {
    onUnsettledChange?.(pending || unknown);
  }, [onUnsettledChange, pending, unknown]);

  async function refresh() {
    setLoading(true);
    setScopeError('');
    try {
      setScope(await readCsShipHoldScope(shipmentId, orderId));
    } catch (error) {
      setScope(null);
      setScopeError(
        parseServerError(error).status === 403
          ? '보류 범위를 조회할 권한이 없습니다.'
          : '보류 범위를 불러오지 못했어요. 다시 시도해 주세요.'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // shipmentId/orderId are fixed while this dialog is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shipmentId, orderId]);

  const release = (scope?.activeHoldCount ?? 0) > 0;
  const blocked = release ? !scope?.hasUnshipped : !scope?.allDraft;
  const canSubmit =
    canRunHold.status === 'ready' &&
    canRunHold.allowed &&
    !!scope &&
    !blocked &&
    !pending &&
    !sent &&
    !completed;

  async function send(request: Sent) {
    onUnsettledChange?.(true);
    setPending(true);
    setMessage('');
    try {
      await command.mutateAsync(request);
      setUnknown(false);
      setSent(null);
      setCompleted(true);
      setCompletedReason(request.release ? null : (request.reasonKind ?? null));
      setMessage(request.release ? '보류를 풀었어요.' : '보류했어요.');
      onReadinessChanged?.();
      try {
        await onDone();
      } catch {
        setMessage(
          '변경은 저장됐지만 상자 목록을 다시 불러오지 못했어요. 목록을 새로고침해 주세요.'
        );
      }
    } catch (error) {
      const parsed = parseServerError(error);
      if (
        [400, 404, 409].includes(parsed.status ?? 0) &&
        parsed.code !== 'FULFILLMENT_COMMAND_IN_PROGRESS'
      ) {
        setUnknown(false);
        setSent(null);
        const reason = refusal(error);
        setMessage(reason);
        if (parsed.status === 409) onReadinessChanged?.();
        await refresh();
        try {
          await onDone();
        } catch {
          setMessage(
            `${reason} 상자 목록을 다시 불러오지 못했어요. 목록을 새로고침해 주세요.`
          );
        }
      } else if (parsed.status === 403 && !unknown) {
        setUnknown(false);
        setSent(null);
        setMessage('보류를 변경할 권한이 없습니다.');
      } else {
        setUnknown(true);
        setMessage(
          '결과를 확인할 수 없어요. 같은 요청으로 다시 확인해 주세요. 닫아도 됩니다. 다시 열면 지금 보류 상태가 보입니다.'
        );
      }
    } finally {
      setPending(false);
    }
  }

  async function submit() {
    if (
      submitting.current ||
      !canSubmit ||
      !scope ||
      (!release && reasonKind === 'other' && !memo.trim()) ||
      (!release && kind === 'date' && until < kstTomorrow())
    )
      return;

    submitting.current = true;
    onUnsettledChange?.(true);
    setPending(true);

    if (release) {
      let latest: CsShipHoldScope;
      try {
        latest = await readCsShipHoldScope(shipmentId, orderId);
      } catch {
        setScope(null);
        setScopeError(
          '보류 범위를 다시 확인하지 못했어요. 다시 조회해 주세요.'
        );
        setMessage('');
        setPending(false);
        submitting.current = false;
        return;
      }

      if (!sameHoldState(scope, latest)) {
        setScope(latest);
        setMessage('보류가 바뀌었어요. 새 상태를 확인하고 다시 눌러 주세요.');
        onReadinessChanged?.();
        try {
          await onDone();
        } catch {
          setMessage(
            '보류가 바뀌었어요. 새 상태를 확인하고 다시 눌러 주세요. 목록을 새로고침해 주세요.'
          );
        }
        setPending(false);
        submitting.current = false;
        return;
      }
    }

    const reason = release
      ? memo.trim() || '발송보류 해지'
      : reasonKind === 'order_edit'
        ? `주문 수정${memo.trim() ? `: ${memo.trim()}` : ''}`
        : memo.trim() || '발송보류';
    const request: Sent = {
      shipmentId,
      release,
      reason,
      ...(release || kind === 'indefinite' ? {} : { until }),
      idempotencyKey: crypto.randomUUID(),
      ...(release ? {} : { reasonKind }),
    };
    setSent(request);
    try {
      await send(request);
    } finally {
      submitting.current = false;
    }
  }

  const blockedMessage = release
    ? '아직 안 나간 상자가 없어 풀 보류가 없습니다.'
    : scope?.blockReason === 'supplier'
      ? '공급처 상자는 처리할 수 없어요.'
      : scope?.blockReason === 'in_progress'
        ? '이미 출고 준비가 진행 중인 상자가 있어요.'
        : '보류할 수 없는 상자가 있어요. 현재 상태를 다시 확인해 주세요.';

  function closeDialog() {
    if (pending) return;

    onClose();

    if (unknown) {
      void Promise.resolve()
        .then(onDone)
        .catch(() =>
          toast.error(
            '상자 목록을 다시 불러오지 못했어요. 목록을 새로고침해 주세요.'
          )
        );
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && closeDialog()}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[90vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>발송 보류·풀기</DialogTitle>
          <DialogDescription>
            {orderNo ? `주문 ${orderNo} · ` : ''}선택한 상자와 함께 처리되는
            출고주문을 확인합니다.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {loading && <p>보류 범위를 확인하는 중…</p>}
          {scopeError && <p role="alert">{scopeError}</p>}
          {scopeError && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
            >
              다시 조회
            </Button>
          )}
          {scope && (
            <>
              <p>
                지금 기준 출고주문 {scope.fulfillmentOrderCount}개 · 상자{' '}
                {scope.boxCount}개에 영향을 줍니다.
              </p>
              {scope.otherOrderNos.length > 0 && (
                <p>함께 처리되는 다른 주문: {scope.otherOrderNos.join(', ')}</p>
              )}
              <p>
                이 출고주문의 다른 상자와 함께 묶인 다른 주문도 함께{' '}
                {release ? '풀립니다' : '보류됩니다'}.
              </p>
              {release &&
                scope.activeHoldCount < scope.fulfillmentOrderCount && (
                  <p>일부 출고주문의 보류도 함께 풀립니다.</p>
                )}
              {release && scope.hasProgressed && (
                <p>이미 진행 중이거나 나간 상자에는 영향이 없습니다.</p>
              )}
              {release && !completed && (
                <p>현재 보류: {holdUntilText(scope)}</p>
              )}
              {blocked && !message.startsWith(blockedMessage) && (
                <p role="alert">{blockedMessage}</p>
              )}
              {!release && !blocked && (
                <>
                  <label className="block space-y-1">
                    <span>보류 종류</span>
                    <select
                      aria-label="보류 종류"
                      className="w-full rounded-md border border-input bg-background px-3 py-2"
                      value={kind}
                      onChange={(event) =>
                        setKind(event.target.value as 'date' | 'indefinite')
                      }
                    >
                      <option value="indefinite">무기한 보류</option>
                      <option value="date">날짜 보류</option>
                    </select>
                  </label>
                  {kind === 'date' && (
                    <>
                      <label className="block space-y-1">
                        <span>해제 예정일</span>
                        <Input
                          aria-label="해제 예정일"
                          type="date"
                          min={kstTomorrow()}
                          value={until}
                          onChange={(event) => setUntil(event.target.value)}
                        />
                      </label>
                      <p>이 날 0시부터 다시 출고 준비에 표시됩니다.</p>
                    </>
                  )}
                </>
              )}
              {!blocked && (
                <>
                  {!release && (
                    <label className="block space-y-1">
                      <span>보류 사유</span>
                      <select
                        aria-label="보류 사유"
                        className="w-full rounded-md border border-input bg-background px-3 py-2"
                        value={reasonKind}
                        onChange={(event) =>
                          setReasonKind(
                            event.target.value as
                              | 'standard'
                              | 'order_edit'
                              | 'other'
                          )
                        }
                      >
                        <option value="standard">일반 보류</option>
                        <option value="order_edit">주문 수정</option>
                        <option value="other">직접 입력</option>
                      </select>
                    </label>
                  )}
                  <label className="block space-y-1">
                    <span>메모</span>
                    <Input
                      aria-label="메모"
                      value={memo}
                      onChange={(event) => setMemo(event.target.value)}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {message && <p role="status">{message}</p>}
          {completedReason &&
            scope &&
            scope.otherOrderNos.length > 0 &&
            canCreateIntake.status === 'ready' &&
            canCreateIntake.allowed &&
            onStartIntake && (
              <p>
                CS 건은 지금 보고 있는 주문 하나에만 기록됩니다. 함께 처리된
                다른 주문에는 기록되지 않아요.
              </p>
            )}
          {scope &&
            !unknown &&
            !completed &&
            canRunHold.status === 'ready' &&
            !canRunHold.allowed && (
              <p role="alert">발송 보류를 변경할 권한이 없습니다.</p>
            )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={closeDialog}
          >
            닫기
          </Button>
          {completed &&
            completedReason &&
            canCreateIntake.status === 'ready' &&
            canCreateIntake.allowed &&
            onStartIntake && (
              <Button
                type="button"
                onClick={() => {
                  onClose();
                  window.setTimeout(() => onStartIntake(completedReason), 0);
                }}
              >
                CS 건도 접수
              </Button>
            )}
          {unknown && sent ? (
            <Button
              type="button"
              disabled={pending}
              onClick={() => void send(sent)}
            >
              같은 요청 확인
            </Button>
          ) : scope && !blocked && !completed ? (
            <Button
              type="button"
              disabled={
                !canSubmit ||
                (!release && reasonKind === 'other' && !memo.trim()) ||
                (!release && kind === 'date' && until < kstTomorrow())
              }
              onClick={() => void submit()}
            >
              {release ? '보류 풀기' : '보류하기'}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
