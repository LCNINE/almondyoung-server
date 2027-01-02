'use client';

import { Suspense, useRef, useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { usePermissionCheck } from '@/hooks/use-permission';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import {
  usePaymentIntentDetail,
  useCaptureIntent,
  useCancelIntent,
  useRefundIntent,
  useApproveRefundRequest,
  usePrintStatusByIntent,
  useMedusaOrderBySession,
  isOrphanPayment,
  approvedAt,
  printRefundGate,
  printRefundGateMessage,
  isMoneyMoved,
  PRINT_REFUND_RESTRICTED_NOTE,
  PRINT_PARTIAL_CANCEL_GUIDE,
  PRINT_DEFECT_OVERRIDE_LABEL,
  PRINT_ORPHAN_PAYMENT_NOTE,
  partialCancelHref,
  csCancelHref,
  isFullRefund,
  REFUND_SEND_LIMIT_MS,
  useStartRefundWait,
  useCheckRefundWait,
} from '@/lib/services/wallet';
import Link from 'next/link';
import { Checkbox } from '@/components/ui/checkbox';
import { PaymentMethodTypeCell } from '@/components/table/table-cells/wallet/payment-method-type-cell';
import { UserDetailGeneralContent } from '@/app/(admin)/users/[id]/user-detail-general';
import { toast } from 'sonner';
import { refundFormError, REFUND_KINDS, refundKindLabel, type RefundKind } from '@/lib/api/domains/wallet/refund-kind';
import { pendingRefundToast } from '@/lib/api/domains/wallet/refund-execution';
import { recoverRefundedMedusaOrder } from '@/lib/services/wallet/refund-order-recovery';
import { RefundWaitNotice } from './refund-wait-notice';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TOSS_BANKS } from '@/lib/constants/toss-banks';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

const errMessage = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback;

function PaymentMethodInfoContent({ intentId }: { intentId: string }) {
  const { data } = usePaymentIntentDetail(intentId);
  const pm = data.paymentMethod;

  return (
    <div className="p-4">
      {pm ? (
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">유형</span>
            <PaymentMethodTypeCell value={pm.type} tossVirtualAccount={data.tossVirtualAccount} />
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">표시명</span>
            <span>{pm.displayName ?? '-'}</span>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">결제수단 없음</p>
      )}
    </div>
  );
}

function PaymentMethodInfo({ intentId }: { intentId: string }) {
  return (
    <Container className="divide-y">
      <Header title="결제수단" />
      <Suspense fallback={<div className="flex justify-center p-4"><Spinner /></div>}>
        <PaymentMethodInfoContent intentId={intentId} />
      </Suspense>
    </Container>
  );
}

function ActionButtonsContent({ intentId }: { intentId: string }) {
  const intentQuery = usePaymentIntentDetail(intentId);
  const { data } = intentQuery;
  const capture = useCaptureIntent(intentId);
  const cancel = useCancelIntent(intentId);
  const refund = useRefundIntent(intentId);
  const startWait = useStartRefundWait(intentId);
  const checkWait = useCheckRefundWait(intentId);
  const printStatus = usePrintStatusByIntent(intentId);
  const hasActivePrint = printStatus.data?.hasActivePrint;
  // 상품 하자 환불이면 와우프레스 주문은 그대로 두고 환불만 한다(인쇄 취소를 보내지 않는다)
  const [defectConfirmed, setDefectConfirmed] = useState(false);
  const sessionId = typeof data.metadata?.medusaSessionId === 'string' ? data.metadata.medusaSessionId : null;
  // 수집 전 결제만 Medusa 에 주문이 있는지 묻는다. 주문 생성이 실패한 결제는 수집될 일이 없어 그대로 두면 영영 막힌다
  const uncollected = printStatus.data?.hasActivePrint === false && printStatus.data.channelOrderId === null;
  const sessionOrder = useMedusaOrderBySession(sessionId, uncollected);
  const gateFor = (
    status: typeof printStatus.data,
    intent: Pick<typeof data, 'status' | 'metadata' | 'charges'>,
    action: 'refund' | 'cancel',
    order: typeof sessionOrder.data
  ) =>
    printRefundGate(status, {
      medusaOrder: typeof intent.metadata?.medusaSessionId === 'string',
      moneyCaptured: action === 'refund' || isMoneyMoved(intent.status),
      defectConfirmed,
      orphanPayment: isOrphanPayment(order, approvedAt(intent.charges), Date.now()),
    });
  const refundGate = gateFor(printStatus.data, data, 'refund', sessionOrder.data);
  const orphanPayment = uncollected && isOrphanPayment(sessionOrder.data, approvedAt(data.charges), Date.now());
  const cancelGate = gateFor(printStatus.data, data, 'cancel', sessionOrder.data);
  // 화면의 상태는 낡을 수 있다(수집 전에 연 화면, 그 사이 결제 완료 등). 누르는 순간 결제와 인쇄 상태를 둘 다 다시 읽어
  // 판정하고, 어느 쪽이든 읽지 못하면 막는다(실패한 refetch 는 이전 data 를 그대로 돌려준다)
  // 재조회를 기다리는 동안 mutation 의 isPending 은 아직 false 다. 연속 클릭이 둘 다 통과해 환불이 두 번 나가지 않게
  // 재조회부터 mutation 이 끝날 때까지 한 번에 하나만 돈다
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const exclusive = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const confirmGate = async (action: 'refund' | 'cancel'): Promise<typeof data | null> => {
    const [intent, print] = await Promise.all([intentQuery.refetch(), printStatus.refetch()]);
    let gate =
      intent.isError || print.isError || !intent.data ? 'unknown' : gateFor(print.data, intent.data, action, undefined);
    if (gate === 'uncollected' && intent.data && sessionId) {
      const order = await sessionOrder.refetch();
      gate = order.isError ? 'unknown' : gateFor(print.data, intent.data, action, order.data);
    }
    if (gate === 'open' && intent.data) return intent.data;
    toast.error(printRefundGateMessage(gate));
    return null;
  };
  const { canRun } = usePermissionCheck();

  const [refundOpen, setRefundOpen] = useState(false);
  const [refundChargeId, setRefundChargeId] = useState('');
  const [refundAmount, setRefundAmount] = useState<number | ''>('');
  const [refundKind, setRefundKind] = useState<RefundKind | ''>('');
  const [refundReasonMessage, setRefundReasonMessage] = useState('');
  // 무통장(가상계좌) 환불은 토스에 환불받을 계좌를 넘겨야 자동 송금된다.
  const [refundBank, setRefundBank] = useState('');
  const [refundAccountNumber, setRefundAccountNumber] = useState('');
  const [refundHolderName, setRefundHolderName] = useState('');

  const isBankTransfer = data.paymentMethod?.type === 'BANK_TRANSFER';
  // 무통장 환불은 환불계좌 3필드가 모두 있어야 자동 처리 가능.
  const bankRefundReady = !isBankTransfer || (!!refundBank && !!refundAccountNumber && !!refundHolderName);

  const canCapture = data.status === 'AUTHORIZED' && canRun(useCaptureIntent);
  // AWAITING_DEPOSIT(무통장 입금대기) 포함 — 미입금 건을 입금확인 전에 거절/취소할 수 있어야 한다.
  // wallet 의 CANCELABLE_INTENT_STATUSES 가 이미 허용하며, 취소 시 선생성 주문 취소 + 예약재고 해제까지
  // 웹훅(handleCancelProjection)이 처리한다.
  const canCancel = [
    'CREATED',
    'PROCESSING',
    'REQUIRES_ACTION',
    'AUTHORIZED',
    'SUCCEEDED',
    'AWAITING_DEPOSIT',
  ].includes(data.status) && canRun(useCancelIntent);
  const isAwaitingDeposit = data.status === 'AWAITING_DEPOSIT';

  const succeededCharges = data.charges.filter(
    (c) => c.status === 'SUCCEEDED' && (c.operation === 'AUTHORIZE' || c.operation === 'CAPTURE'),
  );
  const medusaOrder = typeof data.metadata?.medusaSessionId === 'string';
  const canRefund = succeededCharges.length > 0 && canRun(useRefundIntent) && (!medusaOrder || canRun(useApproveRefundRequest));
  const canRecoverOrder = medusaOrder && data.refunds.length > 0 && canRun(useApproveRefundRequest);

  const amountLabel = `${data.payableAmount.toLocaleString('ko-KR')} ${data.currency}`;

  const handleCapture = async () => {
    try {
      await capture.mutateAsync();
      toast.success('매입 처리 완료');
    } catch (e) {
      toast.error(errMessage(e, '매입 처리 실패'));
    }
  };

  const handleCancel = () => exclusive(cancelNow);
  const cancelNow = async () => {
    if (cancelGate !== 'open' || !(await confirmGate('cancel'))) return;
    try {
      await cancel.mutateAsync();
      toast.success(isAwaitingDeposit ? '입금 거절(주문 취소) 완료' : '취소 처리 완료');
    } catch (e) {
      toast.error(errMessage(e, isAwaitingDeposit ? '입금 거절 실패' : '취소 처리 실패'));
    }
  };

  const resetRefundForm = () => {
    setRefundOpen(false);
    setRefundChargeId('');
    setRefundAmount('');
    setRefundKind('');
    setRefundReasonMessage('');
    setRefundBank('');
    setRefundAccountNumber('');
    setRefundHolderName('');
  };

  const handleRefund = () => exclusive(refundNow);
  const recoverOrder = async (responseLost = false) => {
    try {
      const result = await recoverRefundedMedusaOrder(intentId);
      if (result.status === 'not_fully_refunded') {
        toast.info(responseLost
          ? '환불 응답을 확인하지 못했습니다. Wallet 완료액이 아직 부족하므로 주문 취소를 요청하지 않았습니다. 내역을 다시 확인하세요.'
          : 'Wallet 환불 완료액이 결제액보다 작아 주문 취소를 요청하지 않았습니다.');
      } else if (result.skipped === 'no_sales_order' || result.skipped === 'already_shipped') {
        toast.error('환불은 확인됐지만 주문 취소가 자동 처리되지 않았습니다. 주문·출고 상태를 확인하세요.');
      } else {
        toast.success('환불된 주문의 취소 요청을 확인했습니다.');
      }
      await intentQuery.refetch();
    } catch (e) {
      toast.error(`주문 취소 확인 실패: ${errMessage(e, '재시도해 주세요')}`);
    }
  };
  const handleRecoverOrder = () => exclusive(recoverOrder);
  const refundNow = async () => {
    if (refundGate !== 'open' || !refundChargeId || !refundKind || refundFormError({ kind: refundKind, amount: refundAmount }) || !bankRefundReady) return;
    const latest = await confirmGate('refund');
    if (!latest) return;
    const linkedOrder = medusaOrder && canRun(useApproveRefundRequest);
    // 전액이면 돈을 보내기 전에 출고부터 멈춘다. 멈추지 못했으면 환불도 보내지 않는다
    let waiting = false;
    if (linkedOrder && isFullRefund(latest, refundAmount as number)) {
      const startedAt = Date.now();
      try {
        waiting = (await startWait.mutateAsync()) !== null;
      } catch (e) {
        const reason = errMessage(e, '');
        toast.error(
          reason === UNKNOWN_RESULT_MESSAGE
            ? '출고를 멈췄는지 확인하지 못해 환불을 보내지 않았습니다. 다시 눌러 주세요.'
            : `출고를 멈추지 못해 환불을 보내지 않았습니다. 다시 눌러 주세요. ${reason}`.trim()
        );
        return;
      }
      // 탭이 멈췄다가 늦게 이어지면 서버가 이미 보류를 풀었을 수 있다
      if (Date.now() - startedAt > REFUND_SEND_LIMIT_MS) {
        toast.error('출고를 멈춘 뒤 시간이 많이 지나 환불을 보내지 않았습니다. 다시 눌러 주세요.');
        return;
      }
    }
    // 여기서 못 이어도 서버가 1분마다 확인해 끝낸다
    const settleWait = async () => {
      if (waiting) await checkWait.mutateAsync().catch(() => undefined);
    };
    try {
      const result = await refund.mutateAsync({
        chargeId: refundChargeId,
        amount: refundAmount as number,
        kind: refundKind,
        reasonMessage: refundReasonMessage || undefined,
        // 무통장 환불계좌 (있으면 토스가 해당 계좌로 자동 송금)
        refundReceiveAccount: isBankTransfer
          ? { bank: refundBank, accountNumber: refundAccountNumber.replace(/[^0-9]/g, ''), holderName: refundHolderName }
          : undefined,
      });
      if (result.status === 'FAILED') {
        toast.error(`환불 실패: ${result.reasonMessage ?? result.failureCode ?? 'PG 오류'}`);
        await settleWait();
        return;
      }
      if (result.status === 'PENDING') {
        toast.info(
          waiting
            ? `${pendingRefundToast(isBankTransfer)} 환불이 끝나면 주문을 자동으로 취소합니다.`
            : pendingRefundToast(isBankTransfer)
        );
        await settleWait();
        resetRefundForm();
        return;
      }
      if (linkedOrder) {
        await recoverOrder();
        await settleWait();
      } else {
        toast.success('환불 처리 완료');
      }
      resetRefundForm();
    } catch (e) {
      // Wallet 응답이 유실됐어도 환불을 재요청하지 않고 장부를 읽어 주문 취소만 복구한다.
      if (linkedOrder) {
        await recoverOrder(true);
        await settleWait();
      } else {
        toast.error(errMessage(e, '환불 결과를 확인하지 못했습니다. 결제 내역을 다시 확인하세요.'));
      }
    }
  };

  const openRefundDialog = () => {
    if (succeededCharges.length === 1) {
      setRefundChargeId(succeededCharges[0]!.id);
    }
    setRefundOpen(true);
  };

  if (!canCapture && !canCancel && !canRefund && !canRecoverOrder) return null;

  return (
    <>
      <div className="p-4 space-y-2">
        {(canRefund || canCancel) && (hasActivePrint !== false || refundGate === 'uncollected' || orphanPayment) && (
          <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
            {hasActivePrint === true ? (
              <>
                <p className="text-xs text-amber-800">{PRINT_REFUND_RESTRICTED_NOTE}</p>
                <p className="text-xs text-amber-800">{PRINT_PARTIAL_CANCEL_GUIDE}</p>
                <Button asChild size="sm" variant="outline" className="w-full">
                  <Link href={partialCancelHref(printStatus.data?.channelOrderId)}>주문내역에서 부분 취소하기</Link>
                </Button>
                <label className="flex items-center gap-2 text-xs text-amber-900">
                  <Checkbox
                    checked={defectConfirmed}
                    onCheckedChange={(checked) => setDefectConfirmed(checked === true)}
                  />
                  {PRINT_DEFECT_OVERRIDE_LABEL}
                </label>
              </>
            ) : refundGate === 'uncollected' ? (
              <p className="text-xs text-amber-800">{printRefundGateMessage('uncollected')}</p>
            ) : orphanPayment ? (
              <p className="text-xs text-amber-800">{PRINT_ORPHAN_PAYMENT_NOTE}</p>
            ) : (
              <p className="text-xs text-amber-800">
                {printStatus.isError ? printRefundGateMessage('unknown') : '인쇄 주문 상태를 확인하는 중입니다.'}
              </p>
            )}
          </div>
        )}
        {canCapture && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button className="w-full" disabled={capture.isPending}>
                {capture.isPending ? '처리 중...' : '매입 (Capture)'}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>매입(Capture) 처리</AlertDialogTitle>
                <AlertDialogDescription>
                  결제{' '}
                  <span className="font-semibold text-foreground">
                    {amountLabel}
                  </span>{' '}
                  건을 실제로 매입(자금 확정)합니다. 이 작업은 되돌릴 수 없습니다.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={capture.isPending}>
                  취소
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={capture.isPending}
                  onClick={() => void handleCapture()}
                >
                  매입 확정
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        {canRefund && (
          <Button
            className="w-full"
            variant="outline"
            onClick={openRefundDialog}
            disabled={busy || refundGate !== 'open'}
          >
            환불 (Refund)
          </Button>
        )}
        {canRecoverOrder && (
          <Button className="w-full" variant="outline" onClick={() => void handleRecoverOrder()} disabled={busy}>
            환불된 주문 취소 확인·재시도
          </Button>
        )}
        {canCancel && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                className="w-full"
                variant="destructive"
                disabled={busy || cancel.isPending || cancelGate !== 'open'}
              >
                {cancel.isPending
                  ? '처리 중...'
                  : isAwaitingDeposit
                    ? '입금 거절 (주문 취소)'
                    : '취소 (Cancel)'}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {isAwaitingDeposit ? '입금 거절(주문 취소) 처리' : '결제 취소 처리'}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {isAwaitingDeposit ? (
                    <>
                      미입금 무통장 건{' '}
                      <span className="font-semibold text-foreground">
                        {amountLabel}
                      </span>{' '}
                      을(를) 거절하고 선생성된 주문을 취소합니다(예약 재고 해제).
                      이 작업은 되돌릴 수 없습니다.
                    </>
                  ) : (
                    <>
                      결제{' '}
                      <span className="font-semibold text-foreground">
                        {amountLabel}
                      </span>{' '}
                      건을 취소(void)합니다. 이 작업은 되돌릴 수 없습니다.
                    </>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={cancel.isPending}>
                  닫기
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={busy || cancel.isPending || cancelGate !== 'open'}
                  onClick={() => void handleCancel()}
                >
                  {isAwaitingDeposit ? '입금 거절' : '취소 확정'}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>

      <Dialog open={refundOpen} onOpenChange={setRefundOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>환불 처리</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {succeededCharges.length > 1 && (
              <div className="space-y-2">
                <Label>Charge 선택</Label>
                <select
                  className="w-full border rounded p-2 text-sm"
                  value={refundChargeId}
                  onChange={(e) => setRefundChargeId(e.target.value)}
                >
                  <option value="">선택하세요</option>
                  {succeededCharges.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.id.slice(0, 8)}... ({c.operation}, {c.amount.toLocaleString('ko-KR')}원)
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-2">
              <Label>환불 금액</Label>
              <Input
                type="number"
                min={1}
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value ? Number(e.target.value) : '')}
                placeholder="환불 금액"
              />
              {medusaOrder && refundAmount !== '' && refundAmount > 0 && (
                isFullRefund(data, refundAmount) ? (
                  <p className="text-xs text-muted-foreground">
                    전액 환불이라 출고를 먼저 멈추고, 환불이 끝나면 주문을 취소합니다.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    일부 금액만 환불하면 주문과 상자는 그대로 나갑니다. 상품을 빼려면{' '}
                    <Link className="underline" href={csCancelHref(printStatus.data?.salesOrderId)}>
                      CS에서 상품을 취소
                    </Link>
                    해 주세요.
                  </p>
                )
              )}
            </div>
            <div className="space-y-2">
              <Label>종류</Label>
              <select
                className="w-full border rounded p-2 text-sm"
                value={refundKind}
                onChange={(e) => setRefundKind(e.target.value as RefundKind | '')}
              >
                <option value="">선택하세요</option>
                {REFUND_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {refundKindLabel(k)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label>메모 (선택)</Label>
              <Input
                value={refundReasonMessage}
                onChange={(e) => setRefundReasonMessage(e.target.value)}
                placeholder="관리자 환불 처리"
              />
            </div>
            {isBankTransfer && (
              <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs text-amber-700">
                  무통장(가상계좌) 환불 — 환불받을 계좌로 토스가 자동 송금합니다. 예금주명이 정확해야 하며(실명 검증), 약 2영업일 소요됩니다.
                </p>
                <div className="space-y-2">
                  <Label>환불 은행</Label>
                  <select
                    className="w-full border rounded p-2 text-sm"
                    value={refundBank}
                    onChange={(e) => setRefundBank(e.target.value)}
                  >
                    <option value="">은행 선택</option>
                    {TOSS_BANKS.map((b) => (
                      <option key={b.code} value={b.code}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label>환불 계좌번호</Label>
                  <Input
                    value={refundAccountNumber}
                    onChange={(e) => setRefundAccountNumber(e.target.value)}
                    placeholder="숫자만 입력"
                    inputMode="numeric"
                  />
                </div>
                <div className="space-y-2">
                  <Label>예금주명</Label>
                  <Input
                    value={refundHolderName}
                    onChange={(e) => setRefundHolderName(e.target.value)}
                    placeholder="예금주명"
                  />
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRefundOpen(false)}>
              취소
            </Button>
            <Button
              onClick={handleRefund}
              disabled={busy || refund.isPending || refundGate !== 'open' || !refundChargeId || refundFormError({ kind: refundKind, amount: refundAmount }) !== null || !bankRefundReady}
            >
              {refund.isPending ? '처리 중...' : '환불 실행'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ActionButtons({ intentId }: { intentId: string }) {
  return (
    <Container className="divide-y">
      <Header title="액션" />
      <Suspense fallback={<div className="flex justify-center p-4"><Spinner /></div>}>
        <ActionButtonsContent intentId={intentId} />
      </Suspense>
    </Container>
  );
}

function UserInfoContent({ intentId }: { intentId: string }) {
  const { data } = usePaymentIntentDetail(intentId);

  if (!data.userId) return null;

  return (
    <Container className="divide-y">
      <Header title="회원 기본 정보" />
      <Suspense fallback={<div className="flex justify-center p-4"><Spinner /></div>}>
        <UserDetailGeneralContent userId={data.userId} />
      </Suspense>
    </Container>
  );
}

function UserInfo({ intentId }: { intentId: string }) {
  return (
    <Suspense fallback={<div className="flex justify-center p-4"><Spinner /></div>}>
      <UserInfoContent intentId={intentId} />
    </Suspense>
  );
}

export function PaymentDetailSidebar({ intentId }: { intentId: string }) {
  return (
    <div className="flex w-full flex-col gap-y-3">
      <UserInfo intentId={intentId} />
      <PaymentMethodInfo intentId={intentId} />
      <RefundWaitNotice intentId={intentId} />
      <ActionButtons intentId={intentId} />
    </div>
  );
}
