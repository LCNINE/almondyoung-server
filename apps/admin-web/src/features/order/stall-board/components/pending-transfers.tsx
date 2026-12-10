'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Check, Send } from 'lucide-react';
import { CanOpen } from '@/components/auth/can';
import { RefundConfirmCell } from '@/features/payments/components/refund-table/confirm-cell';
import { BankRefundButton } from '@/features/payments/components/refund-table/bank-refund-button';
import { useReadGate } from '@/features/main/read-gate';
import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { salesOrders } from '@/lib/api/domains/orders/sales-orders.client';
import { formatDwell } from '@/lib/api/domains/orders/order-progress.shape';
import { pendingTransfersOf } from '@/lib/api/domains/wallet/refund-execution';
import { refundKindLabel } from '@/lib/api/domains/wallet/refund-kind';
import { isServedInStage } from '@/lib/demo/capabilities';
import type { SalesOrderDto } from '@/lib/types/dto/orders';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { bankName } from '@/lib/utils/manual-refund';
import { cn } from '@/lib/utils/ui';
import {
  PENDING_TRANSFER_LIMIT,
  usePendingRefunds,
} from '@/lib/services/wallet/queries';

export const PENDING_TRANSFER_READ = ['payment.refund.read'] as const;
const ORDER_READ = ['order.order.read'] as const;
/** 시연 단계는 wallet 을 섬기지 않는다 — 부르지도 그리지도 않는다 */
export const PENDING_TRANSFER_SERVED = isServedInStage(
  '/api/proxy/wallet',
  process.env.NEXT_PUBLIC_APP_STAGE
);

const DELAY_ALERT_MS = 3 * 24 * 60 * 60 * 1000;

type Filter = 'all' | 'ready' | 'needsAccount';

const ACTION_CLASS =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-[13px]';

function accountText(refund: RefundDto): string | null {
  const account = refund.refundReceiveAccount;

  if (!account) return null;

  const tail = account.accountNumber.includes('*')
    ? account.accountNumber
    : `****${account.accountNumber.slice(-4)}`;

  return `${bankName(account.bank)} ${tail}`;
}

function useOrdersByIntent(intentIds: string[]) {
  const gate = useReadGate(ORDER_READ);

  return useQuery({
    queryKey: ['sales-orders', 'by-wallet-intent', intentIds],
    enabled: gate.enabled && intentIds.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await salesOrders.getSalesOrders({
        walletIntentIds: intentIds,
        limit: PENDING_TRANSFER_LIMIT,
      });
      const byIntent = new Map<string, SalesOrderDto>();

      for (const order of res.data) {
        if (order.walletIntentId && !byIntent.has(order.walletIntentId)) {
          byIntent.set(order.walletIntentId, order);
        }
      }

      return byIntent;
    },
  });
}

/**
 * 취소는 끝났고 고객 계좌로 송금해야 하는 환불 — 정산이 끝나면 주문은 이 단계에서 빠지지만 송금은 남는다.
 * [송금 완료]를 누르면 목록이 다시 읽혀 여기서 빠진다.
 */
export function PendingTransfers(props: { now: Date }) {
  const gate = useReadGate(PENDING_TRANSFER_READ);
  const q = usePendingRefunds({
    enabled: gate.enabled && PENDING_TRANSFER_SERVED,
  });
  const [filter, setFilter] = useState<Filter>('all');
  const rows = q.data ? pendingTransfersOf(q.data.data) : [];
  const ordersByIntent = useOrdersByIntent([
    ...new Set(rows.map((r) => r.intentId)),
  ]);

  if (!PENDING_TRANSFER_SERVED || gate.pending) return null;
  if (gate.failed || gate.hiddenReason) {
    return (
      <p className="border-b px-4 py-2.5 text-xs text-muted-foreground">
        송금 대기 환불 ·{' '}
        {gate.hiddenReason ?? '권한을 확인하지 못해 보이지 못했습니다.'}
      </p>
    );
  }
  if (q.isPending) {
    return (
      <p className="border-b px-4 py-2.5 text-xs text-muted-foreground">
        송금 대기 환불을 확인하는 중…
      </p>
    );
  }
  if (q.isError) {
    return (
      <p className="border-b px-4 py-2.5 text-xs text-red-600">
        송금 대기 환불을 불러오지 못했습니다.{' '}
        <button
          type="button"
          className="font-medium underline"
          onClick={() => void q.refetch()}
        >
          다시 확인
        </button>
      </p>
    );
  }

  const more = q.data.total > PENDING_TRANSFER_LIMIT;

  if (rows.length === 0 && !more) return null;

  const ready = rows.filter((r) => r.refundReceiveAccount);
  const needsAccount = rows.filter((r) => !r.refundReceiveAccount);
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  const oldest = rows[0];
  const shown =
    filter === 'ready' ? ready : filter === 'needsAccount' ? needsAccount : rows;
  const delayOf = (r: RefundDto) =>
    props.now.getTime() - new Date(r.createdAt).getTime();

  const chips: { key: Filter; label: string; count: number }[] = [
    { key: 'all', label: '전체', count: rows.length },
    { key: 'ready', label: '바로 송금', count: ready.length },
    { key: 'needsAccount', label: '계좌 필요', count: needsAccount.length },
  ];

  return (
    <div className="flex flex-col gap-3 border-b px-4 py-4">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold">
          송금 대기 환불 {rows.length.toLocaleString('ko-KR')}건
        </h3>
        <span className="text-xs text-muted-foreground">
          취소는 끝났고 고객 계좌로 송금해야 합니다. 송금한 뒤 [송금 완료]를
          누르면 여기서 빠집니다.
        </span>
      </div>

      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Stat label="고객에게 돌려줄 돈" value={`${total.toLocaleString('ko-KR')}원`} />
          <Stat label="바로 송금할 수 있음" value={`${ready.length}건`} />
          <Stat label="계좌부터 받아야 함" value={`${needsAccount.length}건`} />
          <Stat
            label="가장 오래 지연된 환불"
            value={formatDwell(delayOf(oldest))}
            alert={delayOf(oldest) >= DELAY_ALERT_MS}
          />
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-hidden rounded-md border">
          <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
            {chips.map((c) => (
              <button
                key={c.key}
                type="button"
                aria-pressed={filter === c.key}
                className={cn(
                  'rounded-full border px-3 py-0.5 text-[13px]',
                  filter === c.key
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'bg-white text-slate-700 hover:bg-slate-50'
                )}
                onClick={() => setFilter(c.key)}
              >
                {c.label} {c.count}
              </button>
            ))}
            <span className="ml-auto text-xs text-muted-foreground">
              오래 지연된 순
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-slate-50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">고객 · 주문번호</th>
                  <th className="px-4 py-2 text-left font-medium">환불 사유</th>
                  <th className="px-4 py-2 text-left font-medium">받을 계좌</th>
                  <th className="px-4 py-2 text-right font-medium">돌려줄 돈</th>
                  <th className="px-4 py-2 text-right font-medium">지연된 날</th>
                  <th className="px-4 py-2 text-right font-medium">할 일</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <TransferRow
                    key={r.id}
                    refund={r}
                    order={ordersByIntent.data?.get(r.intentId)}
                    delayMs={delayOf(r)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {more && (
        <CanOpen screen="/payments/refunds">
          <Link
            target="_blank"
            rel="noopener noreferrer"
            href="/payments/refunds?status=PENDING"
            className="text-xs text-blue-600 hover:underline"
          >
            대기 환불이 더 있습니다 — 환불 내역에서 모두 보기
          </Link>
        </CanOpen>
      )}
    </div>
  );
}

function Stat(props: { label: string; value: string; alert?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border bg-white px-3 py-2.5">
      <span className="text-xs text-muted-foreground">{props.label}</span>
      <span
        className={cn(
          'text-lg font-bold tabular-nums',
          props.alert && 'text-red-600'
        )}
      >
        {props.value}
      </span>
    </div>
  );
}

function TransferRow(props: {
  refund: RefundDto;
  order: SalesOrderDto | undefined;
  delayMs: number;
}) {
  const { refund: r, order } = props;
  const account = accountText(r);
  const orderNo = order
    ? formatCustomerOrderNo(order.displayOrderNo, order.orderDate, order.channelOrderId)
    : null;

  return (
    <tr className="border-t hover:bg-slate-50">
      <td className="px-4 py-2.5">
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold">{order?.customerName ?? '—'}</span>
          <CanOpen screen="/payments">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              href={`/payments/${encodeURIComponent(r.intentId)}`}
              className="whitespace-nowrap font-mono text-xs text-blue-600 hover:underline"
            >
              {orderNo ?? '결제 보기'}
            </Link>
          </CanOpen>
        </div>
      </td>
      <td className="px-4 py-2.5">
        <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-xs">
          {refundKindLabel(r.kind)}
        </span>
      </td>
      <td className="px-4 py-2.5">
        {account ? (
          <span className="whitespace-nowrap font-medium">{account}</span>
        ) : (
          <span className="whitespace-nowrap text-[13px] text-red-700">
            고객에게 받아야 함
          </span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right">
        <span className="whitespace-nowrap text-base font-bold tabular-nums">
          {r.amount.toLocaleString('ko-KR')}원
        </span>
      </td>
      <td
        className={cn(
          'whitespace-nowrap px-4 py-2.5 text-right tabular-nums',
          props.delayMs >= DELAY_ALERT_MS
            ? 'font-semibold text-red-600'
            : 'text-muted-foreground'
        )}
      >
        {formatDwell(props.delayMs)}
      </td>
      <td className="px-4 py-2.5">
        <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
          <BankRefundButton
            refund={r}
            label={
              <>
                <Send className="size-3.5" aria-hidden="true" />
                송금하기
              </>
            }
            className={cn(
              ACTION_CLASS,
              'w-[104px] font-semibold',
              account
                ? 'border border-[#1c84c6] bg-[#1c84c6] text-white hover:bg-[#1873ad]'
                : 'border border-[#1c84c6] bg-white text-[#1c84c6] hover:bg-sky-50'
            )}
          />
          <RefundConfirmCell
            refund={r}
            variant="outline"
            label={
              <>
                <Check className="size-3.5" aria-hidden="true" />
                송금 완료
              </>
            }
            className={cn(ACTION_CLASS, 'w-24 text-slate-600 hover:text-slate-900')}
          />
        </div>
      </td>
    </tr>
  );
}
