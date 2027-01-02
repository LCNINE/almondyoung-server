'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { parseServerError } from '@/lib/api/server-error';
import {
  useCancelCustomerReturn,
  useCloseCustomerReturnMissing,
  useReleaseCustomerExchange,
  useRequestCustomerReturnPrepay,
  useRestartCustomerReturn,
  useRetryCustomerReturnPickup,
  useReturnSettlementPreview,
  useSettleHeldCustomerReturn,
} from '@/lib/services/customer-returns';
import type { CustomerReturnView, RestartCustomerReturnBody, ReturnSettlementPreview } from '@/lib/types/dto/customer-returns';
import {
  releaseExchangeLabel,
  releaseExchangeSuccessMessage,
  type CustomerReturnAction,
} from '../../customer-return-actions';
import { parseHoldDeduction, parseNonNegativeAmount, parsePrepayAmount, requiredMemo } from '../../customer-return-action-input';
import { RETURN_ACTION_LABELS } from '../../customer-return-labels';
import { formatWon } from '../format';

interface Props {
  view: CustomerReturnView;
  action: CustomerReturnAction;
  onClose: () => void;
}

const RESTART_TARGET = {
  retrySettlement: ['settlement', 'retry'],
  manualSettlement: ['settlement', 'manual'],
  retryPrepayment: ['prepayment', 'retry'],
  manualPrepayment: ['prepayment', 'manual'],
} as const;

export function CustomerReturnActionDialog({ view, action, onClose }: Props) {
  const { kind } = action;
  const orderId = view.order.channelOrderId;
  const returnId = view.channelReturnId;

  const cancel = useCancelCustomerReturn();
  const closeMissing = useCloseCustomerReturnMissing();
  const settleHeld = useSettleHeldCustomerReturn();
  const prepay = useRequestCustomerReturnPrepay();
  const restart = useRestartCustomerReturn();
  const retryPickup = useRetryCustomerReturnPickup();
  const releaseExchange = useReleaseCustomerExchange();
  const title = kind === 'releaseExchange' ? releaseExchangeLabel(view) : RETURN_ACTION_LABELS[kind];

  // 미리보기는 금액을 정하는 두 대화상자가 열려 있을 때만 부른다
  const preview = useReturnSettlementPreview(orderId, returnId, { enabled: kind === 'settleHeld' || kind === 'prepay' });

  const [memo, setMemo] = useState('');
  const [deductionText, setDeductionText] = useState('');
  const [amountText, setAmountText] = useState<string | null>(null);
  const [refundMode, setRefundMode] = useState<'auto' | 'manual'>('auto');
  const [alreadyText, setAlreadyText] = useState('');
  const [dropConfirmed, setDropConfirmed] = useState(false);

  const itemValue = preview.data?.itemValue;
  const prepayText = amountText ?? (preview.data ? String(preview.data.defaultPrepayAmount) : '');
  const deduction = parseHoldDeduction(deductionText, itemValue);
  const prepayAmount = parsePrepayAmount(prepayText, itemValue);
  const already = parseNonNegativeAmount(alreadyText);
  const memoValue = requiredMemo(memo);

  const restartBody = (): RestartCustomerReturnBody | undefined => {
    if (action.needs === 'alreadyRefundedAmount' && already !== null) return { alreadyRefundedAmount: already };
    if (action.needs === 'dropHoldDeduction') return { dropHoldDeduction: true };
    return undefined;
  };

  const ready = (() => {
    switch (kind) {
      case 'closeMissing':
        return memoValue !== null;
      case 'settleHeld':
        return deduction !== null && memoValue !== null;
      case 'prepay':
        return prepayAmount !== null && memoValue !== null;
      case 'retrySettlement':
        if (action.needs === 'alreadyRefundedAmount') return already !== null;
        if (action.needs === 'dropHoldDeduction') return dropConfirmed;
        return true;
      default:
        return true;
    }
  })();

  const mutations = [cancel, closeMissing, settleHeld, prepay, restart, retryPickup, releaseExchange];
  const pending = mutations.some((m) => m.isPending);

  const done = (message: string) => ({
    onSuccess: () => {
      toast.success(message);
      onClose();
    },
    onError: (e: unknown) => toast.error(parseServerError(e).message),
  });

  const submit = () => {
    switch (kind) {
      case 'cancel':
        return cancel.mutate({ orderId, returnId }, done('취소했습니다. 목록에는 몇 분 뒤 반영됩니다.'));
      case 'closeMissing':
        if (memoValue === null) return;
        return closeMissing.mutate({ id: view.id, body: { memo: memoValue } }, done('미도착으로 닫았습니다.'));
      case 'settleHeld':
        if (deduction === null || memoValue === null) return;
        return settleHeld.mutate({ id: view.id, body: { deduction, memo: memoValue } }, done('보류 정산을 요청했습니다.'));
      case 'prepay':
        if (prepayAmount === null || memoValue === null) return;
        return prepay.mutate(
          { id: view.id, body: { amount: prepayAmount, refundMode, memo: memoValue } },
          done('선환불을 요청했습니다.')
        );
      case 'retryPickup':
        return retryPickup.mutate({ id: view.id }, done('회수를 다시 접수했습니다.'));
      case 'releaseExchange':
        // 409(이미 정산·취소됨)·400 은 서버 문구 그대로
        return releaseExchange.mutate({ id: view.id }, done(releaseExchangeSuccessMessage(view)));
      default: {
        const [target, how] = RESTART_TARGET[kind];
        return restart.mutate({ id: view.id, target, kind: how, body: restartBody() }, done('다시 요청했습니다.'));
      }
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{view.order.orderNo}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          {kind === 'cancel' && <p>도착 전 반품을 취소합니다.</p>}

          {(kind === 'settleHeld' || kind === 'prepay') && (
            <PreviewLine
              loading={preview.isFetching}
              preview={preview.data}
              onRetry={() => void preview.refetch()}
            />
          )}

          {kind === 'settleHeld' && (
            <Field label="보류 차감액(원)" htmlFor="hold-deduction">
              <Input
                id="hold-deduction"
                inputMode="numeric"
                value={deductionText}
                onChange={(e) => setDeductionText(e.target.value)}
              />
              <HoldRefundNote view={view} preview={preview.data} amount={parseNonNegativeAmount(deductionText)} />
            </Field>
          )}

          {kind === 'prepay' && (
            <>
              <Field label={itemValue !== undefined ? `선환불 금액(1 ~ ${formatWon(itemValue)})` : '선환불 금액(원)'}>
                <Input inputMode="numeric" value={prepayText} onChange={(e) => setAmountText(e.target.value)} />
              </Field>
              <RadioGroup value={refundMode} onValueChange={(v) => setRefundMode(v === 'manual' ? 'manual' : 'auto')} className="flex gap-4">
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="rm-auto" value="auto" />
                  <Label htmlFor="rm-auto">자동 환불</Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="rm-manual" value="manual" />
                  <Label htmlFor="rm-manual">계좌 송금</Label>
                </div>
              </RadioGroup>
            </>
          )}

          {(kind === 'closeMissing' || kind === 'settleHeld' || kind === 'prepay') && (
            <Field label="메모" htmlFor="return-action-memo">
              <Textarea id="return-action-memo" value={memo} onChange={(e) => setMemo(e.target.value)} rows={3} />
            </Field>
          )}

          {kind === 'retrySettlement' && action.needs === 'alreadyRefundedAmount' && (
            <Field label="이미 환불한 금액(원)">
              <Input inputMode="numeric" value={alreadyText} onChange={(e) => setAlreadyText(e.target.value)} />
              <p className="mt-1 text-xs text-muted-foreground">없으면 0</p>
            </Field>
          )}

          {kind === 'retrySettlement' && action.needs === 'dropHoldDeduction' && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={dropConfirmed} onChange={(e) => setDropConfirmed(e.target.checked)} />
              보류 차감을 빼고 정산합니다
            </label>
          )}

          {kind === 'retryPickup' && <p>한진에 회수를 다시 접수합니다.</p>}

          {kind === 'releaseExchange' && <ReleaseExchangeNote view={view} />}

          {(kind === 'manualSettlement' || kind === 'manualPrepayment') && <p>계좌로 직접 송금하는 건으로 바꿉니다.</p>}
          {(kind === 'retryPrepayment' || (kind === 'retrySettlement' && !action.needs)) && <p>같은 조건으로 다시 요청합니다.</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            닫기
          </Button>
          <Button disabled={!ready || pending} onClick={submit}>
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 교환품 보내기는 되돌릴 수 없다 — 시트에서 한 번, 여기서 한 번 눌러야 나간다 */
function ReleaseExchangeNote({ view }: { view: CustomerReturnView }) {
  if (view.exchangeReleasedAt) {
    return <p>교환품은 이미 출고를 지시했습니다. 보류된 검수를 정산합니다.</p>;
  }
  return (
    <div className="space-y-1">
      <p>교환품 상자를 엽니다. 상자는 출고 화면에 나타나고, 연 뒤에는 이 교환을 취소할 수 없습니다.</p>
      {(view.status === 'expected' || view.status === 'arrived') && (
        <p className="text-muted-foreground">아직 검수 전입니다 — 돌아올 상품을 받기 전에 먼저 보냅니다.</p>
      )}
      {view.status === 'held' && <p className="text-muted-foreground">보류된 검수를 정산하고 교환품을 보냅니다.</p>}
    </div>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

const feeTotal = ({ feeEstimate: f }: ReturnSettlementPreview) => f.returnShipping + f.freeShippingBreak + f.roundTrip;

function PreviewLine(props: { loading: boolean; preview?: ReturnSettlementPreview; onRetry: () => void }) {
  const { preview } = props;
  if (!preview) {
    if (props.loading) return <p className="text-muted-foreground">금액을 불러오는 중</p>;
    return (
      <div className="flex items-center gap-2">
        <p className="text-red-600">금액을 불러오지 못했습니다.</p>
        <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
          다시 불러오기
        </Button>
      </div>
    );
  }
  return (
    <p className="text-muted-foreground">
      상품값 {formatWon(preview.itemValue)} · 택배비 예상 {formatWon(feeTotal(preview))}
      {preview.prepaidAmount > 0 ? ` · 먼저 환불 ${formatWon(preview.prepaidAmount)}` : ''}
    </p>
  );
}

/** 적은 차감액이면 고객이 얼마를 받는지 — 정산처럼 먼저 환불 → 택배비 → 차감 순으로 뺀다 */
function HoldRefundNote(props: { view: CustomerReturnView; preview?: ReturnSettlementPreview; amount: number | null }) {
  const { view, preview, amount } = props;
  if (amount === null) return null;
  if (!preview) {
    return amount > 0 ? (
      <p className="text-xs text-muted-foreground">금액을 불러와야 차감할 수 있습니다. 차감이 없으면 0을 적으세요.</p>
    ) : null;
  }
  if (amount > preview.itemValue) {
    return <p className="text-xs text-red-600">상품값 {formatWon(preview.itemValue)}보다 많이 뺄 수 없습니다.</p>;
  }
  const missing = view.lines.reduce((sum, line) => sum + line.missingQty, 0);
  const refund = Math.max(0, preview.itemValue - preview.prepaidAmount - feeTotal(preview) - amount);
  const target = view.feeBearer === 'seller' ? '상품값에서' : '고객에게';
  const more = preview.prepaidAmount > 0 ? '더 ' : '';
  return (
    <div className="space-y-1 text-xs">
      {refund > 0 ? (
        <p className="font-medium">
          {`${target} ${more}돌려줄 금액 ${missing > 0 ? '최대' : '약'} ${formatWon(refund)}`}
        </p>
      ) : (
        <p className="font-medium text-red-600">{`${target} ${more}돌려줄 금액이 없습니다(0원).`}</p>
      )}
      {missing > 0 && <p className="text-muted-foreground">{`안 온 상품 ${missing}개 값은 여기서 더 빠집니다.`}</p>}
      {view.feeBearer === 'seller' && (
        <p className="text-muted-foreground">처음 낸 배송비를 돌려주는 반품이면 그만큼 더 나갑니다.</p>
      )}
    </div>
  );
}
