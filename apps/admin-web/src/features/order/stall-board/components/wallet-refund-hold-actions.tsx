'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Can, CanOpen } from '@/components/auth/can';
import { useRecheckWalletRefund } from '@/lib/services/orders/mutations';
import type { ProgressItem } from '@/lib/api/domains/orders/order-progress.shape';

/** 정체 보드의 Wallet 보류와 전액 환불 종결을 현장 작업으로 연결한다. */
export function WalletRefundHoldActions({
  item,
  inList = true,
  onRefresh,
}: {
  item: ProgressItem;
  inList?: boolean;
  onRefresh?: () => Promise<boolean>;
}) {
  const recheck = useRecheckWalletRefund();
  const previous = useRef({
    salesOrderId: item.salesOrderId,
    state: item.state,
  });

  useEffect(() => {
    const prior = previous.current;
    previous.current = { salesOrderId: item.salesOrderId, state: item.state };

    if (
      prior.salesOrderId !== item.salesOrderId ||
      (prior.state !== item.state && item.state === 'wallet_review_required')
    ) {
      recheck.reset();
    }
  }, [item.salesOrderId, item.state, recheck.reset]);

  if (!inList) {
    return (
      <p role="status">
        이 주문은 현재 정체 목록에서 빠졌습니다. 새 상태를 다시 확인하세요.
      </p>
    );
  }

  if (item.state === 'wallet_check_wait') {
    return (
      <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm">
        Wallet 상태를 확인하지 못해 출고주문 생성을 보류했습니다. 자동 재확인
        중입니다.
      </p>
    );
  }

  if (item.state === 'wallet_refund_pending') {
    return (
      <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm">
        Wallet 환불이 진행 중입니다. 일부 금액만 환불 중이어도 완료 여부가
        정해질 때까지 출고주문 생성을 보류하고 자동 재확인합니다.
      </p>
    );
  }

  if (item.state === 'wallet_review_required') {
    return (
      <div className="rounded border border-amber-200 bg-amber-50 p-2 text-sm">
        <p>
          Wallet 확인을 여러 번 실패해 자동 재시도를 멈췄습니다. Wallet 복구와
          환불 상태를 먼저 확인하세요.
        </p>
        {item.walletIntentId && (
          <CanOpen screen="/payments">
            <Link href={`/payments/${encodeURIComponent(item.walletIntentId)}`}>
              Wallet 결제 확인
            </Link>
          </CanOpen>
        )}
        <Can
          run={useRecheckWalletRefund}
          fallback={
            <p>주문 취소 권한이 있는 담당자에게 재확인을 요청하세요.</p>
          }
        >
          <button
            type="button"
            disabled={recheck.isPending || recheck.isError || recheck.isSuccess}
            onClick={() => recheck.mutate(item.salesOrderId)}
            className="mt-2 rounded border border-amber-700 bg-white px-2 py-1 disabled:opacity-50"
          >
            Wallet 다시 확인
          </button>
        </Can>
        {recheck.isSuccess && (
          <p role="status">
            같은 주문을 재확인 대기열에 넣었습니다. 결과를 다시 읽어 주세요.
          </p>
        )}
        {recheck.isError && (
          <div role="alert">
            응답을 확인하지 못했습니다. 지금 상태를 다시 읽은 뒤 진행하세요.
            {onRefresh && (
              <button
                type="button"
                onClick={() => {
                  void onRefresh().then((readSucceeded) => {
                    if (readSucceeded) recheck.reset();
                  });
                }}
              >
                현재 상태 다시 읽기
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (item.state === 'wallet_refunded_cancel_check') {
    return (
      <div className="rounded border border-amber-200 bg-amber-50 p-2 text-sm">
        <p>
          Wallet 전액 환불을 확인해 Core 출고 대기를 종결했습니다. Medusa 주문
          취소는 아직 확인해야 합니다.
        </p>
        <CanOpen
          screen="/order/history"
          fallback={<p>주문 취소 권한이 있는 담당자에게 넘기세요.</p>}
        >
          <Link
            href={`/order/history?orderNo=${encodeURIComponent(item.channelOrderId)}`}
          >
            주문 취소 확인하러 가기
          </Link>
        </CanOpen>
      </div>
    );
  }

  return null;
}
