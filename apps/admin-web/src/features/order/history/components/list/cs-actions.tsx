'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { CanOpen } from '@/components/auth/can';
import { toast } from 'sonner';
import { isPendingBankRefund } from '@/features/payments/components/refund-table/bank-refund';
import { ManualRefundTodo } from '@/features/order/cancel-settlement/manual-refund-todo';
import { SettlementActions } from '@/features/order/cancel-settlement/settlement-actions';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  cancelActionOf,
  cancelRequestOnLine,
  settlementLabel,
  settlementReason,
  settlementTiming,
} from '@/lib/api/domains/orders/cancel-request.shape';
import {
  useAdminManualRefundComplete,
  useAdminRetryRefund,
  useAdminWaiveRefund,
} from '@/lib/services/orders';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { refundDecisionActionsOf } from '../../hooks/refund-decision-actions';
import { bankRefundsForRow } from '../../hooks/use-order-bank-refunds';
import { MANUAL_REASON_LABELS } from '../modals/cancel-order-modal';
import type { WorkRow } from '../../utils/work-rows';
import { OrderBankRefundCard } from '../table/order-bank-refund-card';
import { LIST_ACTION, LIST_FORM_TABLE } from '@/components/common/list-styles';
import { ActionLine } from './list-dialog';

const REFUND_TEXT: Record<string, string> = {
  succeeded: '환불이 끝났습니다.',
  pending: '환불을 처리하는 중입니다.',
  requested: '환불을 요청했습니다.',
  failed: '자동 환불에 실패했습니다.',
  manual_pending: '환불을 어떻게 할지 정해야 합니다.',
  waived: '환불하지 않기로 했습니다.',
};

function RetryRefundAction({
  orderId,
  label,
}: {
  orderId: string;
  label: string;
}) {
  const retry = useAdminRetryRefund();
  const { canRun } = usePermissionCheck();

  if (!canRun(useAdminRetryRefund)) {
    return null;
  }

  const run = async () => {
    if (!window.confirm('결제한 수단으로 실제 돈이 환불됩니다. 계속할까요?')) {
      return;
    }

    try {
      const { refundStatus } = await retry.mutateAsync(orderId);

      if (refundStatus === 'succeeded') {
        toast.success('환불이 완료되었습니다.');
      } else if (refundStatus === 'pending') {
        toast.info(
          '환불 결과를 확인 중입니다. 결제 내역을 확인하세요. 재시도 버튼이 남으면 같은 요청으로 다시 조회할 수 있습니다.'
        );
      } else {
        toast.error('환불 재시도 실패. 결제 관리에서 수동 처리하세요.');
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : '환불 재시도 중 오류가 발생했습니다.'
      );
    }
  };

  return (
    <ActionLine
      label={retry.isPending ? '처리 중' : label}
      description="결제한 수단으로 돈을 돌려줍니다."
      disabled={retry.isPending}
      onClick={() => void run()}
    />
  );
}

function WaiveRefundAction({
  orderId,
  refundLinkId,
}: {
  orderId: string;
  refundLinkId?: string;
}) {
  const waive = useAdminWaiveRefund();
  const { canRun } = usePermissionCheck();

  if (!canRun(useAdminWaiveRefund)) {
    return null;
  }

  const run = async () => {
    if (!window.confirm('환불하지 않기로 결정합니다. 계속할까요?')) {
      return;
    }

    try {
      await waive.mutateAsync({ id: orderId, refundLinkId });
      toast.success('환불 안 함으로 기록했습니다.');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '처리 중 오류가 발생했습니다.'
      );
    }
  };

  return (
    <ActionLine
      label={waive.isPending ? '처리 중' : '환불 안 함'}
      description="돌려줄 돈이 없을 때 누릅니다. 환불 없이 끝냅니다."
      disabled={waive.isPending}
      onClick={() => void run()}
    />
  );
}

function RefundBlock({
  row: r,
  onManualRefund,
}: {
  row: WorkRow;
  onManualRefund: () => void;
}) {
  const { canRun } = usePermissionCheck();
  const { walletIntentId, refundStatus } = r;
  const cancelled = r.orderStatus === 'cancelled';
  // 환불 값은 이 환불이 걸린 줄에만 들어온다
  const decision = refundDecisionActionsOf({ ...r, isFirstOfOrder: true });
  const reason =
    refundStatus === 'manual_pending' && r.manualReason
      ? MANUAL_REASON_LABELS[r.manualReason]
      : undefined;
  const canRetry =
    cancelled &&
    refundStatus === 'failed' &&
    !r.refundNeedsBalanceReconciliation;
  const canComplete =
    canRun(useAdminManualRefundComplete) &&
    (refundStatus === 'manual_pending' ||
      (cancelled && !!r.refundNeedsBalanceReconciliation));
  // 계좌 송금으로 바꾼 취소는 환불 내역의 완료 처리로 끝난다
  const showPayment =
    !!walletIntentId &&
    (refundStatus === 'manual_pending' ||
      (cancelled &&
        (['failed', 'succeeded', 'pending'].includes(refundStatus ?? '') ||
          (r.isFirstOfOrder && r.cancelRequest?.refundMode === 'manual'))));

  if (!refundStatus && !showPayment) {
    return null;
  }

  return (
    <Field label="환불">
      {refundStatus && (
        <p className="font-bold">
          {r.refundNeedsBalanceReconciliation
            ? '환불 잔액이 맞지 않습니다.'
            : (REFUND_TEXT[refundStatus] ?? refundStatus)}
        </p>
      )}
      {r.refundNeedsBalanceReconciliation && (
        <p>결제 내역에서 기존 환불과 남은 금액을 확인해 주세요.</p>
      )}
      {reason && <p className="text-[#666]">사유 : {reason}</p>}
      {refundStatus === 'manual_pending' &&
        r.refundEstimateAmount != null &&
        r.refundEstimateAmount > 0 && (
          <p>예상 금액 : {r.refundEstimateAmount.toLocaleString()}원</p>
        )}
      {/* 결정 대기는 core 정산 주문이라 채널 관리자센터가 할 일이 없다 */}
      {refundStatus === 'manual_pending' &&
        r.channel !== 'medusa' &&
        !r.refundAwaitingDecision && (
          <p>판매처 관리자센터에서 환불한 뒤 직접 환불 완료를 눌러 주세요.</p>
        )}
      {canRetry && (
        <RetryRefundAction orderId={r.orderId} label="환불 재시도" />
      )}
      {decision.execute && (
        <RetryRefundAction orderId={r.orderId} label="환불 실행" />
      )}
      {canComplete && (
        <ActionLine
          label="직접 환불 완료"
          description="은행이나 판매처에서 이미 환불했을 때 누릅니다. 돈은 나가지 않고 기록만 남습니다."
          onClick={onManualRefund}
        />
      )}
      {decision.waive && (
        <WaiveRefundAction orderId={r.orderId} refundLinkId={r.refundLinkId} />
      )}
      {showPayment && (
        <ActionLine
          label="결제 보기"
          description="결제와 환불 내역을 새 창에서 봅니다."
          onClick={() =>
            window.open(
              `/payments/${encodeURIComponent(walletIntentId ?? '')}`,
              '_blank'
            )
          }
        />
      )}
    </Field>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <tr>
      <th className="align-top">{label}</th>
      <td>
        <div className="space-y-1.5 py-1">{children}</div>
      </td>
    </tr>
  );
}

/** 이 줄의 취소·환불 상태와 처리 버튼. 할 것이 없으면 없다고 보인다 */
export function CsActions({
  row: r,
  bankRefunds,
  canCancelOrder,
  onCancel,
  onManualRefund,
  csCancelHref,
}: {
  row: WorkRow;
  bankRefunds: RefundDto[];
  canCancelOrder: boolean;
  onCancel: () => void;
  onManualRefund: () => void;
  csCancelHref?: string;
}) {
  const rowBankRefunds = bankRefundsForRow(r, bankRefunds);
  const needsBankAccount = rowBankRefunds.some(isPendingBankRefund);
  const cancelled = r.orderStatus === 'cancelled';
  const action = cancelled ? null : cancelActionOf(r);
  const request = r.cancelRequest;
  const settlement = request?.settlement;
  // 요청한 줄에만 보이고, 정산 버튼은 주문에 한 번만 둔다
  const onLine =
    request?.status === 'settling'
      ? cancelRequestOnLine(request, r.lineId, r.isFirstOfOrder)
      : null;
  const settling = cancelled
    ? r.isFirstOfOrder &&
      request?.status === 'settling' &&
      !!settlement &&
      rowBankRefunds.length === 0
    : action?.kind === 'settling' && onLine !== null && !needsBankAccount;
  const canCancel =
    canCancelOrder &&
    (action?.kind === 'cancel' || action?.kind === 'rejected');
  const refundHidden = cancelled && rowBankRefunds.length > 0;
  const showCancelState =
    cancelled ||
    settling ||
    action?.kind === 'rejected' ||
    action?.kind === 'seller_center' ||
    r.warehouseCancelPendingQty > 0;
  const legacyCancel = (
    <ActionLine
      label={
        action?.kind === 'rejected'
          ? '다시 요청'
          : action?.label === '강제취소'
            ? '강제 취소하기'
            : '취소하기'
      }
      description="취소할 상품과 수량을 고르는 창이 열립니다."
      onClick={onCancel}
    />
  );

  return (
    <table className={LIST_FORM_TABLE}>
      <tbody>
        {showCancelState && (
          <Field label="취소 상태">
            {cancelled && <p className="font-bold">취소된 주문입니다.</p>}
            {settling && (
              <>
                <p className="font-bold">
                  취소 요청 :{' '}
                  {settlement ? settlementLabel(settlement) : '환불 처리 중'}
                  {!cancelled &&
                    onLine?.quantity != null &&
                    ` (${onLine.quantity}개)`}
                </p>
                {settlement && (cancelled || onLine?.first) && (
                  <>
                    <p className="text-[#666]">
                      {settlementTiming(settlement, Date.now())}
                    </p>
                    {settlementReason(settlement) && (
                      <p className="text-[#c20000]">
                        {settlementReason(settlement)}
                      </p>
                    )}
                    <ManualRefundTodo
                      settlement={settlement}
                      walletIntentId={r.walletIntentId}
                      length="short"
                    />
                    <SettlementActions
                      salesOrderId={r.orderId}
                      settlement={settlement}
                      walletIntentId={r.walletIntentId}
                    />
                  </>
                )}
              </>
            )}
            {action?.kind === 'rejected' && (
              <p className="font-bold text-[#c20000]">
                취소하지 못했습니다. {action.reason}
              </p>
            )}
            {action?.kind === 'seller_center' && (
              <p>{action.label}해 주세요.</p>
            )}
            {r.warehouseCancelPendingQty > 0 && (
              <p>
                창고에서 상자를 빼야 {r.warehouseCancelPendingQty}개 취소가
                끝납니다.
                {r.fulfillmentOrderId && (
                  <Link
                    href={`/order/fulfillments/${r.fulfillmentOrderId}`}
                    className="ml-1 text-[#1d4f91] underline"
                  >
                    출고 보기
                  </Link>
                )}
              </p>
            )}
          </Field>
        )}
        {rowBankRefunds.length > 0 && (
          <Field label="계좌 환불">
            {rowBankRefunds.map((refund) => (
              <OrderBankRefundCard key={refund.id} refund={refund} />
            ))}
          </Field>
        )}
        {!refundHidden && (
          <RefundBlock row={r} onManualRefund={onManualRefund} />
        )}
        {canCancel && (
          <Field label="주문 취소">
            {action?.kind === 'cancel' &&
            action.label === '취소' &&
            csCancelHref ? (
              <CanOpen screen="/cs/management" fallback={legacyCancel}>
                <div className="flex items-center gap-2.5">
                  <Link href={csCancelHref} className={LIST_ACTION}>
                    CS에서 상품 취소
                  </Link>
                  <span className="text-[#666]">
                    해당 주문과 상품의 취소 작업 화면을 엽니다.
                  </span>
                </div>
              </CanOpen>
            ) : (
              legacyCancel
            )}
          </Field>
        )}
        {!showCancelState && !canCancel && !r.refundStatus && (
          <Field label="처리">할 수 있는 처리가 없습니다.</Field>
        )}
      </tbody>
    </table>
  );
}
