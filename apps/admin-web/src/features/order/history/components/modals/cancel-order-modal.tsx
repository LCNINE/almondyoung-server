'use client';

import { useEffect, useId, useState } from 'react';
import { walletApi } from '@/lib/api/domains/wallet';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { toast } from 'sonner';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { BankRefundDialog } from '../list/bank-refund-dialog';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_PRIMARY,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '../list/list-dialog';
import { REQUEST_CHANNEL_OPTIONS } from '@/features/order/fulfillments/detail/operation-reasons';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { useAdminCancelSalesOrder } from '@/lib/services/orders';
import type { OrderLineRow } from '@/features/order/history/hooks/use-order-rows';
import type { CancelSalesOrderLineDto } from '@/lib/types/dto/orders';
import { cancelRequestToast, isCancelRequested } from '@/lib/api/domains/orders/cancel-request.shape';

/** 취소 주체 표기. 역할 이름이 아니다 */
export const CANCELLED_BY_ADMIN = 'admin';

export const CANCEL_REASON_CODES = [
  { value: 'CUSTOMER_REQUEST', label: '고객 요청' },
  { value: 'OUT_OF_STOCK', label: '재고 부족' },
  { value: 'ADMIN_REQUEST', label: '관리자 처리' },
  { value: 'CHANNEL_CANCEL', label: '채널 취소' },
  { value: 'PAYMENT_FAILED', label: '결제 실패' },
  { value: 'OTHER', label: '기타' },
];

interface Props {
  order: OrderLineRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type CancelResult = {
  scope: 'full' | 'partial';
  refundStatus: string;
  isShipped: boolean;
  refundAmount?: number;
  manualReason?: string | null;
};

export const MANUAL_REASON_LABELS: Record<string, string> = {
  CHANNEL_ORDER: '판매처에서 직접 환불하는 주문',
  NO_WALLET_INTENT: '결제 정보 없음',
  NO_ORDER_TOTAL: '주문 총액 정보 없음',
  NO_LINE_PRICING: '상품 단가 정보 없음',
  ZERO_REFUND_AMOUNT: '계산된 환불 금액이 0원 (전액 할인 등)',
};

function RefundStatusPanel({ result, onClose }: { result: CancelResult; onClose: () => void }) {
  const isPartial = result.scope === 'partial';
  const isSucceeded = result.refundStatus === 'succeeded';
  const isPending = result.refundStatus === 'pending';
  const isManualPending = result.refundStatus === 'manual_pending';

  let title = '';
  let body = '';

  if (isPartial && isSucceeded) {
    title = '부분 취소 및 자동 환불 완료';
    body = result.refundAmount != null
      ? `${result.refundAmount.toLocaleString()}원이 카드 환불 처리되었습니다.`
      : '환불이 정상 처리되었습니다.';
  } else if (isPartial && isPending) {
    title = '부분 취소 완료 · 환불 처리 중';
    body = result.refundAmount != null
      ? `${result.refundAmount.toLocaleString()}원 환불이 진행 중입니다. 결제 > 환불 관리에서 상태를 확인하세요.`
      : '환불이 진행 중입니다. 결제 > 환불 관리에서 상태를 확인하세요.';
  } else if (isPartial && isManualPending) {
    title = result.isShipped ? '부분 취소 접수 완료 · 환불 결정 필요' : '부분 취소 완료 · 환불 결정 필요';
    const reasonLabel = result.manualReason ? MANUAL_REASON_LABELS[result.manualReason] : null;
    // 부분취소는 주문이 살아 있어 환불 실행이 없다 — 목록에 뜨는 버튼은 직접 환불 완료·환불 안 함
    const decide = `C/S상태 칸을 눌러 직접 환불 완료 또는 환불 안 함을 고르세요.${reasonLabel ? ` (사유: ${reasonLabel})` : ''}`;
    body = result.isShipped ? `출고된 상품은 반품/회수 처리가 별도로 필요합니다. ${decide}` : decide;
  } else if (isPartial) {
    title = '부분 취소 완료 · 환불 확인 필요';
    body = '환불 처리에 문제가 발생했습니다. 결제 > 환불 관리에서 확인하세요.';
  } else if (isSucceeded) {
    title = '주문 취소 및 환불 완료';
    body = '카드 환불이 정상 처리되었습니다.';
  } else if (isPending) {
    title = '주문 취소 완료 · 환불 처리 중';
    body = '환불이 진행 중입니다. 결제 > 환불 관리에서 상태를 확인하세요.';
  } else if (isManualPending) {
    title = '주문 취소 완료 · 환불 결정 필요';
    body = '주문내역에서 환불 실행 또는 환불 안 함을 고르세요.';
  } else {
    title = '주문 취소 완료 · 환불 수동 처리 필요';
    body = '자동 환불에 실패하거나 결제 정보가 없습니다. 결제 > 환불 관리에서 수동으로 처리하세요.';
  }

  return (
    <ListDialog
      title="취소 처리 결과"
      className="sm:max-w-[560px]"
      onClose={onClose}
      footer={
        <button type="button" className={LIST_BUTTON_PRIMARY} onClick={onClose}>
          확인
        </button>
      }
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>결과</th>
            <td>
              <b>{title}</b>
            </td>
          </tr>
          <tr>
            <th>안내</th>
            <td>{body}</td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}

export function CancelOrderModal({ order, open, onOpenChange }: Props) {
  const cancelMutation = useAdminCancelSalesOrder();
  const { can } = usePermissionCheck();
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [bankRefund, setBankRefund] = useState<{
    intentId: string;
    excludedRefundIds: string[];
    savedAccount?: RefundDto['refundReceiveAccount'];
  } | null>(null);

  const isShipped = order?.orderStatus === 'shipped' || order?.orderStatus === 'delivered';
  const isProcessing = order?.orderStatus === 'processing';
  const [scope, setScope] = useState<'full' | 'partial'>('full');
  const [lineQuantities, setLineQuantities] = useState<Record<string, number>>({});
  const [reasonCode, setReasonCode] = useState('CUSTOMER_REQUEST');
  const [reasonDetail, setReasonDetail] = useState('');
  const [requestChannel, setRequestChannel] = useState<string | undefined>();
  const [showErrors, setShowErrors] = useState(false);
  const [cancelResult, setCancelResult] = useState<CancelResult | null>(null);

  useEffect(() => {
    if (open && order) {
      setScope(isShipped ? 'partial' : 'full');
      const initial: Record<string, number> = {};
      order.lines.forEach((l) => { initial[l.id] = l.quantity; });
      setLineQuantities(initial);
      setReasonCode('CUSTOMER_REQUEST');
      setReasonDetail('');
      setRequestChannel(undefined);
      setShowErrors(false);
      setCancelResult(null);
      setBankRefund(null);
    }
  }, [open, order?.orderId, isShipped]);

  const uid = useId();
  const channelLabelId = `${uid}-channel-label`;
  const needsChannel = reasonCode === 'CUSTOMER_REQUEST';
  const channelErrorId = `${uid}-channel-error`;
  const channelMissing = needsChannel && !requestChannel;
  const channelError = showErrors && channelMissing;

  const handleSubmit = async () => {
    if (!order) return;
    if (channelMissing) {
      setShowErrors(true);
      return;
    }

    let lines: CancelSalesOrderLineDto[] | undefined;
    if (scope === 'partial') {
      lines = order.lines
        .filter((l) => (lineQuantities[l.id] ?? 0) > 0)
        .map((l) => ({ salesOrderLineId: l.id, quantity: lineQuantities[l.id]! }));
      if (lines.length === 0) {
        toast.error('취소할 수량을 1개 이상 입력하세요.');
        return;
      }
    }

    try {
      setCheckingPayment(true);

      const payment =
        order.channel === 'medusa' &&
        order.walletIntentId &&
        can(['payment.payment.read'])
          ? await walletApi.getPaymentIntentDetail(order.walletIntentId)
          : null;
      const result = await cancelMutation.mutateAsync({
        id: order.orderId,
        body: {
          lines,
          reasonCode: reasonCode || undefined,
          reasonDetail: reasonDetail || undefined,
          cancelledBy: CANCELLED_BY_ADMIN,
          ...(needsChannel && requestChannel ? { requestChannel } : {}),
        },
      });
      if (isCancelRequested(result)) {
        if (payment?.paymentMethod?.type === 'BANK_TRANSFER') {
          setBankRefund({
            intentId: payment.id,
            excludedRefundIds: payment.refunds.map((refund) => refund.id),
            savedAccount: payment.refunds.find(
              (refund) => refund.refundReceiveAccount
            )?.refundReceiveAccount,
          });

          return;
        }

        toast.success(cancelRequestToast(result));
        onOpenChange(false);
        return;
      }
      setCancelResult({
        scope,
        refundStatus: result.refundStatus,
        isShipped,
        refundAmount: result.refundAmount,
        manualReason: result.manualReason,
      });
    } catch (err: unknown) {
      toast.error(getServerDenyMessage(err, '취소하지 못했어요.'));
    } finally {
      setCheckingPayment(false);
    }
  };

  if (!order || !open) return null;

  const close = () => onOpenChange(false);
  const busy = cancelMutation.isPending || checkingPayment;

  if (bankRefund) {
    return <BankRefundDialog {...bankRefund} cancelled onClose={close} />;
  }

  if (cancelResult) {
    return <RefundStatusPanel result={cancelResult} onClose={close} />;
  }

  return (
    <ListDialog
      title="주문 취소"
      className="sm:max-w-[640px]"
      locked={busy}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            onClick={handleSubmit}
            disabled={busy}
          >
            {busy
              ? '처리 중...'
              : scope === 'full'
                ? isProcessing
                  ? '강제 취소 실행'
                  : '전체 취소 실행'
                : '부분 취소 실행'}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={close}
            disabled={busy}
          >
            닫기
          </button>
        </>
      }
    >
      {isShipped && (
        <Notice tone="danger">
          <NoticeLine>
            이미 발송한 주문은 전체 취소를 할 수 없습니다. 부분 취소한 뒤 반품을
            진행해 주세요.
          </NoticeLine>
        </Notice>
      )}
      {isProcessing && (
        <Notice tone="danger">
          <NoticeLine>출고 작업이 진행 중일 수 있습니다.</NoticeLine>
          <NoticeLine>
            강제 취소하면 작업이 중단되고, 꺼내거나 포장한 상품은 제자리에
            돌려놓아야 합니다.
          </NoticeLine>
        </Notice>
      )}
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>주문번호</th>
            <td>{order.orderNo}</td>
          </tr>
          <tr>
            <th className="align-top">취소 범위</th>
            <td>
              <div className="flex gap-1">
                {(
                  [
                    ['full', isProcessing ? '강제 취소' : '전체 취소'],
                    ['partial', '부분 취소'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={scope === value}
                    disabled={value === 'full' && isShipped}
                    className={
                      scope === value ? LIST_SMALL_PRIMARY : LIST_SMALL
                    }
                    onClick={() => setScope(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {scope === 'full' && (
                <p className="mt-1 text-[#666]">
                  {isProcessing
                    ? '진행 중인 출고 작업을 멈추고 잡아 둔 재고를 풉니다.'
                    : '잡아 둔 재고를 풀고, 디지털 상품은 쓸 수 없게 됩니다.'}
                </p>
              )}
            </td>
          </tr>
          {scope === 'partial' && (
            <tr>
              <th className="align-top">취소 수량</th>
              <td>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {order.lines.map((line) => (
                    <div key={line.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 break-words">
                        {line.productName}
                        {line.optionName && (
                          <span className="ml-1.5 text-[#6a58b5]">
                            {line.optionName}
                          </span>
                        )}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={line.quantity}
                        aria-label={`${line.productName} 취소 수량`}
                        className={`${LIST_INPUT} w-16 px-1 text-right`}
                        value={lineQuantities[line.id] ?? line.quantity}
                        onChange={(e) =>
                          setLineQuantities((prev) => ({
                            ...prev,
                            [line.id]: Math.min(
                              line.quantity,
                              Math.max(0, Number(e.target.value))
                            ),
                          }))
                        }
                      />
                      <span className="w-[60px]">/ {line.quantity}개</span>
                    </div>
                  ))}
                </div>
              </td>
            </tr>
          )}
          <tr>
            <th>취소 사유</th>
            <td>
              <select
                aria-label="취소 사유"
                className={`${LIST_INPUT} w-[160px]`}
                value={reasonCode}
                onChange={(e) => {
                  setReasonCode(e.target.value);
                  setRequestChannel(undefined);
                  setShowErrors(false);
                }}
              >
                {CANCEL_REASON_CODES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          {needsChannel && (
            <tr>
              <th className="align-top" id={channelLabelId}>
                요청 경로 (필수)
              </th>
              <td>
                <RadioGroup
                  aria-labelledby={channelLabelId}
                  aria-describedby={channelError ? channelErrorId : undefined}
                  aria-invalid={channelError || undefined}
                  aria-required
                  value={requestChannel ?? ''}
                  onValueChange={setRequestChannel}
                  className="flex flex-wrap gap-x-3.5 gap-y-1 py-1"
                >
                  {REQUEST_CHANNEL_OPTIONS.map((channel) => {
                    const id = `${uid}-channel-${channel.code}`;

                    return (
                      <div
                        key={channel.code}
                        className="flex items-center gap-1"
                      >
                        <RadioGroupItem value={channel.code} id={id} />
                        <label htmlFor={id}>{channel.label}</label>
                      </div>
                    );
                  })}
                </RadioGroup>
                {channelError && (
                  <p
                    id={channelErrorId}
                    role="alert"
                    className="text-[#c20000]"
                  >
                    고객이 요청한 경로를 골라 주세요.
                  </p>
                )}
              </td>
            </tr>
          )}
          <tr>
            <th>상세 사유 (선택)</th>
            <td>
              <input
                aria-label="상세 사유"
                className={`${LIST_INPUT} w-full`}
                value={reasonDetail}
                onChange={(e) => setReasonDetail(e.target.value)}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}
