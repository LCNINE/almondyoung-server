'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  createIdempotentCommand,
  isWaybillIssued,
  isWaybillPendingIssue,
  useIssueWaybill,
  useReissueWaybill,
  useRegisterManualWaybill,
  useVoidWaybill,
  WAYBILL_CARRIERS,
  isCarrierSupported,
} from '@/lib/services/orders';
import { parseServerError } from '@/lib/api/server-error';
import { useShipmentDetail } from '@/lib/services/orders/queries';
import { PendingRequestNotice } from './pending-request-notice';
import {
  forgetPending,
  rememberPending,
  usePendingRequests,
} from './shipment-action-pending';
import type {
  CarrierCode,
  ShipmentAdminDetail,
  ShipmentWaybillHistory,
} from '@/lib/types/dto/fulfillment';
import { carrierLabel, waybillStatusLabel } from './fulfillment-labels';
import { OperationReasonFields } from './operation-reason-fields';
import {
  canSubmitOperationReason,
  toOperationReasonPayload,
  type OperationReasonValue,
} from './operation-reasons';
import { waybillErrorMessage } from './stuck-waybill';
import {
  activeBatchId,
  shownWaybillActions,
  splitWaybills,
} from './waybill-view';

type Action = 'issue' | 'manual' | 'reissue' | 'void';

const ACTION_TITLE: Record<Action, string> = {
  issue: '운송장 발급',
  manual: '수동 운송장 등록',
  reissue: '운송장 재발급',
  void: '운송장 무효화',
};

const SUBMIT_LABEL: Record<Action, string> = {
  issue: '발급하기',
  manual: '등록하기',
  reissue: '재발급하기',
  void: '무효로 하기',
};

const SUPPORTED_CARRIERS_TEXT = '지금은 한진택배만 발급할 수 있어요.';

const EMPTY_REASON: OperationReasonValue = { otherText: '', note: '' };

function activeVoidableWaybill(
  waybills: ShipmentWaybillHistory[]
): ShipmentWaybillHistory | undefined {
  // 서버가 무효화를 받는 건 발송 전 registered 뿐이다. 멈춘(pending/allocated)·끝난(abandoned/failed) 행에
  // 버튼을 켜 두면 거절만 받는다 — 멈춘 발급은 위의 «중단하고 다시 발급»으로 푼다(#1241).
  return waybills.find((w) => w.status === 'registered');
}

function PendingVoidRecovery({
  shipmentId,
  waybillId,
  busy,
  onResolved,
  onRetry,
}: {
  shipmentId: string;
  waybillId: string;
  busy: boolean;
  onResolved: () => void;
  onRetry: () => void;
}) {
  const detail = useShipmentDetail(shipmentId);
  const voided = detail.data?.waybills.some(
    (waybill) => waybill.id === waybillId && waybill.status === 'voided'
  );

  useEffect(() => {
    if (voided) onResolved();
  }, [voided, onResolved]);

  return (
    <Alert>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>
          {detail.isPending || detail.isFetching
            ? '무효 처리 결과를 확인하는 중이에요.'
            : voided
              ? '송장 기록에서 무효 처리를 확인했어요.'
              : detail.isError
                ? '송장 기록을 읽지 못했어요. 같은 요청 키로 다시 확인할 수 있어요.'
                : '무효 처리 결과를 확인해야 해요. 같은 요청으로 다시 확인할 수 있어요.'}
        </span>
        {!voided && !detail.isPending && !detail.isFetching && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onRetry}
          >
            같은 요청으로 다시 확인
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function WaybillActions({
  shipment,
  voidLockedReason = null,
  requestedAction,
  onVoidCompleted,
  onVoidConflict,
  onPendingKeyChange,
  dialogOnly = false,
}: {
  shipment: ShipmentAdminDetail;
  voidLockedReason?: string | null;
  requestedAction?: {
    kind: 'void';
    requestId: number;
    shipmentId: string;
    replacingPendingKey?: string;
  };
  onVoidCompleted?: () => void;
  onVoidConflict?: () => void;
  onPendingKeyChange?: (key: string | null) => void;
  dialogOnly?: boolean;
}) {
  const { canRun } = usePermissionCheck();
  const issue = useIssueWaybill();
  const manual = useRegisterManualWaybill();
  const reissue = useReissueWaybill();
  const voidWaybill = useVoidWaybill();

  const [action, setAction] = useState<Action | null>(null);
  const [carrier, setCarrier] = useState<CarrierCode>('HANJIN');
  const [trackingNo, setTrackingNo] = useState('');
  const [reason, setReason] = useState('');
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [lastKind, setLastKind] = useState<
    'issue' | 'reissue' | 'manual' | null
  >(null);
  const [pendingNotice, setPendingNotice] = useState<string | null>(null);
  const [reasonValue, setReasonValue] =
    useState<OperationReasonValue>(EMPTY_REASON);
  const [showReasonErrors, setShowReasonErrors] = useState(false);
  const handledRequest = useRef<number | null>(null);
  const replacingPendingKey = useRef<string | null>(null);
  const [pendingVoid, setPendingVoid] = useState<{
    idempotencyKey: string;
    waybillId: string;
    data: ReturnType<typeof toOperationReasonPayload>;
  } | null>(null);
  const leftoverVoids = usePendingRequests(shipment.id).filter(
    (request) =>
      request.action === 'waybill_void' &&
      request.idempotencyKey !== pendingVoid?.idempotencyKey
  );

  useEffect(() => () => onPendingKeyChange?.(null), [onPendingKeyChange]);

  useEffect(() => {
    if (!requestedAction || requestedAction.shipmentId !== shipment.id) return;
    if (handledRequest.current === requestedAction.requestId) return;
    handledRequest.current = requestedAction.requestId;
    if (pendingVoid) return;
    replacingPendingKey.current = requestedAction.replacingPendingKey ?? null;
    setReasonValue(EMPTY_REASON);
    setShowReasonErrors(false);
    setAction('void');
  }, [requestedAction, shipment.id, pendingVoid]);

  const openWithReason = (next: 'void' | 'reissue', oldPendingKey?: string) => {
    replacingPendingKey.current =
      next === 'void' ? (oldPendingKey ?? null) : null;
    setReasonValue(EMPTY_REASON);
    setShowReasonErrors(false);
    if (next === 'reissue') {
      setCarrier('HANJIN');
      setLastKey(null);
      setLastKind(null);
      setPendingNotice(null);
    }
    setAction(next);
  };

  const voidTarget = activeVoidableWaybill(shipment.waybills ?? []);
  const shown = shownWaybillActions(
    shipment.status,
    splitWaybills(shipment.waybills ?? []).current
  );
  const inBatch = !!activeBatchId(shipment.workItems ?? []);

  const busy =
    issue.isPending ||
    manual.isPending ||
    reissue.isPending ||
    voidWaybill.isPending;

  const openIssue = () => {
    setCarrier('HANJIN');
    setTrackingNo('');
    setReason('');
    setLastKey(null);
    setLastKind(null);
    setPendingNotice(null);
    setAction('issue');
  };

  const reflectStatus = (
    status: string | null | undefined,
    kind: 'issue' | 'reissue' | 'manual' = 'issue'
  ) => {
    if (isWaybillIssued(status)) {
      toast.success(
        kind === 'reissue'
          ? '새 송장을 받았어요. 붙어 있는 송장은 떼고 새 송장으로 바꿔 붙여 주세요.'
          : '운송장을 발급했어요.'
      );
      setPendingNotice(null);
      setAction(null);
    } else if (isWaybillPendingIssue(status)) {
      // 비종결 — 성공으로 표시하지 않는다. 동일 키 안전 재시도 안내.
      setPendingNotice(
        '아직 발급이 끝나지 않았어요. 다시 시도해도 같은 요청으로 보내서 송장이 두 장 나오지 않아요.'
      );
      toast.info('발급을 진행하고 있어요.');
      setAction(null);
    } else if (kind === 'reissue') {
      // 재발급은 기존 송장을 먼저 무효로 하므로, 창에 남기면 바꿀 송장 없는 재발급이 된다
      toast.error(
        '기존 송장은 무효가 됐고 새 송장은 받지 못했어요. «운송장 발급»으로 새 송장을 받아 주세요.'
      );
      setPendingNotice(null);
      setAction(null);
    } else {
      toast.error(
        status
          ? `운송장을 발급하지 못했어요 (${waybillStatusLabel(status)}).`
          : '운송장을 발급하지 못했어요.'
      );
      setPendingNotice(null);
    }
  };

  const runIssueLike = async (
    kind: 'issue' | 'reissue',
    originalKey?: string
  ) => {
    // 재발급은 서버가 활성 운송장을 먼저 무효화하므로 무효화와 같이 막는다
    if (kind === 'reissue' && voidLockedReason) {
      toast.error(voidLockedReason);
      return;
    }
    if (!isCarrierSupported(carrier)) {
      toast.error(SUPPORTED_CARRIERS_TEXT);
      return;
    }
    if (
      kind === 'reissue' &&
      !canSubmitOperationReason('waybill_reissue', reasonValue)
    ) {
      setShowReasonErrors(true);
      return;
    }
    const key = createIdempotentCommand(
      {},
      originalKey ?? undefined
    ).idempotencyKey;
    setLastKey(key);
    setLastKind(kind);
    try {
      const data = {
        carrier,
        expectedManifestVersion: shipment.manifestVersion,
      };
      const result =
        kind === 'issue'
          ? await issue.mutateAsync({
              shipmentId: shipment.id,
              data,
              idempotencyKey: key,
            })
          : await reissue.mutateAsync({
              shipmentId: shipment.id,
              data: {
                ...data,
                ...toOperationReasonPayload('waybill_reissue', reasonValue),
              },
              idempotencyKey: key,
            });
      reflectStatus(result.status, kind);
    } catch (error) {
      toast.error(
        waybillErrorMessage(
          error,
          `${ACTION_TITLE[kind === 'issue' ? 'issue' : 'reissue']}에 실패했어요.`
        )
      );
      if (kind === 'reissue') setAction(null);
    }
  };

  const runManual = async (originalKey?: string) => {
    if (!isCarrierSupported(carrier)) {
      toast.error(SUPPORTED_CARRIERS_TEXT);
      return;
    }
    if (!trackingNo.trim()) {
      toast.error('운송장 번호를 입력하세요.');
      return;
    }
    const key = createIdempotentCommand(
      {},
      originalKey ?? undefined
    ).idempotencyKey;
    setLastKey(key);
    setLastKind('manual');
    try {
      const result = await manual.mutateAsync({
        shipmentId: shipment.id,
        data: {
          carrier,
          expectedManifestVersion: shipment.manifestVersion,
          trackingNo: trackingNo.trim(),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
        idempotencyKey: key,
      });
      reflectStatus(result.status, 'manual');
    } catch (error) {
      toast.error(waybillErrorMessage(error, '수동 등록에 실패했어요.'));
    }
  };

  const runVoid = async (pending?: NonNullable<typeof pendingVoid>) => {
    if (voidLockedReason && !pending) {
      toast.error(voidLockedReason);
      return;
    }
    if (!pending && !voidTarget) {
      toast.error('무효로 할 수 있는 송장이 없어요.');
      return;
    }
    if (!pending && !canSubmitOperationReason('waybill_void', reasonValue)) {
      setShowReasonErrors(true);
      return;
    }
    const command = pending ?? {
      idempotencyKey: createIdempotentCommand({}).idempotencyKey,
      waybillId: voidTarget?.id ?? '',
      data: toOperationReasonPayload('waybill_void', reasonValue),
    };
    rememberPending({
      shipmentId: shipment.id,
      action: 'waybill_void',
      idempotencyKey: command.idempotencyKey,
      sentAt: Date.now(),
    });
    if (
      !pending &&
      replacingPendingKey.current &&
      replacingPendingKey.current !== command.idempotencyKey
    ) {
      forgetPending(replacingPendingKey.current);
      replacingPendingKey.current = null;
    }
    onPendingKeyChange?.(command.idempotencyKey);
    try {
      await voidWaybill.mutateAsync({
        waybillId: command.waybillId,
        shipmentId: shipment.id,
        data: command.data,
        idempotencyKey: command.idempotencyKey,
      });
      toast.success('송장을 무효로 했어요.');
      forgetPending(command.idempotencyKey);
      onPendingKeyChange?.(null);
      setPendingVoid(null);
      setAction(null);
      onVoidCompleted?.();
    } catch (error) {
      const { status } = parseServerError(error);
      if (status === 409) onVoidConflict?.();
      if (status === null || status >= 500) {
        setPendingVoid(command);
        setAction(null);
        return;
      }
      forgetPending(command.idempotencyKey);
      onPendingKeyChange?.(null);
      setPendingVoid(null);
      toast.error(waybillErrorMessage(error, '무효화에 실패했어요.'));
    }
  };

  const submit = () => {
    if (action === 'issue') return runIssueLike('issue');
    if (action === 'reissue') return runIssueLike('reissue');
    if (action === 'manual') return runManual();
    if (action === 'void') return runVoid();
  };

  return (
    <div className="space-y-3">
      {!dialogOnly && (
        <div className="flex flex-wrap gap-2 empty:hidden">
          {shown.includes('issue') && canRun(useIssueWaybill) && (
            <Button size="sm" variant="outline" onClick={openIssue}>
              운송장 발급
            </Button>
          )}
          {shown.includes('manual') && canRun(useRegisterManualWaybill) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setTrackingNo('');
                setReason('');
                setLastKey(null);
                setLastKind(null);
                setPendingNotice(null);
                setAction('manual');
              }}
            >
              수동 등록
            </Button>
          )}
          {shown.includes('reissue') && canRun(useReissueWaybill) && (
            <Button
              size="sm"
              variant="outline"
              disabled={!!voidLockedReason}
              onClick={() => openWithReason('reissue')}
            >
              재발급
            </Button>
          )}
          {shown.includes('void') && canRun(useVoidWaybill) && (
            <Button
              size="sm"
              // 취소를 기다리는 상자는 다 빠지면 송장이 저절로 무효가 된다 — 직접 무효화는 보조로 둔다
              variant={shipment.pendingCancellation ? 'outline' : 'destructive'}
              disabled={!voidTarget || !!voidLockedReason || !!pendingVoid}
              onClick={() => openWithReason('void')}
            >
              무효화
            </Button>
          )}
        </div>
      )}

      {pendingVoid && (
        <PendingVoidRecovery
          shipmentId={shipment.id}
          waybillId={pendingVoid.waybillId}
          busy={busy}
          onResolved={() => {
            forgetPending(pendingVoid.idempotencyKey);
            setPendingVoid(null);
            toast.success('송장 기록에서 무효 처리를 확인했어요.');
            onVoidCompleted?.();
          }}
          onRetry={() => void runVoid(pendingVoid)}
        />
      )}

      {!dialogOnly &&
        leftoverVoids.map((request) => (
          <PendingRequestNotice
            key={request.idempotencyKey}
            request={request}
            canRedo={
              shown.includes('void') &&
              canRun(useVoidWaybill) &&
              !!voidTarget &&
              !voidLockedReason &&
              !pendingVoid
            }
            onDismiss={() => forgetPending(request.idempotencyKey)}
            onRedo={() => {
              openWithReason('void', request.idempotencyKey);
            }}
          />
        ))}

      {((shown.includes('void') && canRun(useVoidWaybill)) ||
        (shown.includes('reissue') && canRun(useReissueWaybill))) &&
        voidLockedReason && (
          <p className="text-xs text-muted-foreground">{voidLockedReason}</p>
        )}

      {pendingNotice && (
        <Alert className="border-amber-300 bg-amber-50 dark:bg-amber-950/20">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{pendingNotice}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !lastKey}
              onClick={() => {
                if (lastKind === 'manual') {
                  void runManual(lastKey ?? undefined);
                  return;
                }
                // 재발급은 기존 송장을 이미 무효로 했고, 서버는 발급 단계를 «요청 키:issue»로 실행한다.
                // 같은 재발급을 다시 보내면 대기 중인 송장 때문에 거절되므로 그 발급 단계를 이어 간다
                if (lastKind === 'reissue') {
                  void runIssueLike('issue', `${lastKey}:issue`);
                  return;
                }
                void runIssueLike('issue', lastKey ?? undefined);
              }}
            >
              다시 시도
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Dialog
        open={!!action}
        onOpenChange={(open) => {
          if (!open) {
            replacingPendingKey.current = null;
            setAction(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{action ? ACTION_TITLE[action] : ''}</DialogTitle>
          </DialogHeader>

          {action !== 'void' && (
            <div className="space-y-1.5">
              <Label htmlFor="waybill-carrier">택배사</Label>
              <Select
                value={carrier}
                onValueChange={(v) => setCarrier(v as CarrierCode)}
              >
                <SelectTrigger id="waybill-carrier">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WAYBILL_CARRIERS.map((c) => (
                    <SelectItem
                      key={c}
                      value={c}
                      disabled={!isCarrierSupported(c)}
                    >
                      {carrierLabel(c)}
                      {isCarrierSupported(c) ? '' : ' (준비 중)'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {action === 'manual' && (
            <div className="space-y-1.5">
              <Label htmlFor="waybill-tracking-no">운송장 번호</Label>
              <Input
                id="waybill-tracking-no"
                value={trackingNo}
                onChange={(e) => setTrackingNo(e.target.value)}
              />
            </div>
          )}

          {action === 'void' && inBatch && (
            <Alert className="border-amber-300 bg-amber-50 dark:bg-amber-950/20">
              <AlertDescription className="space-y-2">
                <p>
                  이 상자는 출고 배치에 들어 있어요. 송장을 무효로 하면 새
                  송장을 받을 때까지 현장에서 이 배치를 시작하거나 이 상자를
                  출고할 수 없어요.
                </p>
                {shown.includes('reissue') && canRun(useReissueWaybill) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openWithReason('reissue')}
                  >
                    무효로 하고 바로 새로 발급하기
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          {(action === 'void' || action === 'reissue') && (
            <OperationReasonFields
              type={action === 'void' ? 'waybill_void' : 'waybill_reissue'}
              value={reasonValue}
              onChange={setReasonValue}
              showErrors={showReasonErrors}
            />
          )}

          {action === 'manual' && (
            <div className="space-y-1.5">
              <Label htmlFor="waybill-reason">사유 (선택)</Label>
              <Input
                id="waybill-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          )}

          {action === 'reissue' && voidTarget && (
            <div className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm">
              <p className="font-medium">
                {`바꿀 송장: ${carrierLabel(voidTarget.carrier)} ${voidTarget.trackingNo ?? '번호 없음'}`}
              </p>
              <p className="text-muted-foreground">
                재발급하면 이 번호는 먼저 무효가 돼요. 새 번호 발급은 늦어지거나
                실패할 수 있어요.{' '}
                {inBatch
                  ? '새 송장 번호를 확인한 뒤 물류앱에서 «송장 재출력»으로 출력해, 상자에 붙인 송장과 바꿔 붙여 주세요.'
                  : '새 송장 번호를 확인한 뒤, 출력해 붙인 송장이 있으면 떼고 새 송장으로 바꿔 붙여 주세요.'}
              </p>
            </div>
          )}

          {action === 'void' && (
            <p className="text-xs text-muted-foreground">
              {voidTarget
                ? `무효로 할 송장: ${carrierLabel(voidTarget.carrier)} ${voidTarget.trackingNo ?? '번호 없음'}`
                : '무효로 할 수 있는 송장이 없어요.'}
            </p>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                replacingPendingKey.current = null;
                setAction(null);
              }}
            >
              취소
            </Button>
            <Button
              variant={action === 'void' ? 'destructive' : 'default'}
              onClick={() => void submit()}
              disabled={busy}
            >
              {busy ? '처리 중…' : action ? SUBMIT_LABEL[action] : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
