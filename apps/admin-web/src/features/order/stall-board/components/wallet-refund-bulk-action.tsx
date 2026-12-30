'use client';

import { useState } from 'react';
import { Can } from '@/components/auth/can';
import { useRecheckAllWalletRefunds } from '@/lib/services/orders/mutations';

/** Wallet 복구 뒤 수동 확인 대기 전체를 같은 CAS 조건으로 다시 판정한다. */
export function WalletRefundBulkAction({
  count,
  onRefresh,
}: {
  count: number;
  onRefresh: () => Promise<boolean>;
}) {
  const [walletRestored, setWalletRestored] = useState(false);
  const recheck = useRecheckAllWalletRefunds();

  if (count < 1) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-amber-200 bg-amber-50 p-2 text-sm">
      <span>결제 확인 대기 {count.toLocaleString('ko-KR')}건</span>
      <label className="flex items-center gap-1">
        <input
          type="checkbox"
          checked={walletRestored}
          onChange={(event) => setWalletRestored(event.target.checked)}
        />
        결제 서비스가 다시 정상인 것을 확인했습니다
      </label>
      <Can
        run={useRecheckAllWalletRefunds}
        fallback={
          <span>
            주문 취소 권한이 있는 담당자에게 일괄 재확인을 요청하세요.
          </span>
        }
      >
        <button
          type="button"
          disabled={
            !walletRestored ||
            recheck.isPending ||
            recheck.isError ||
            recheck.isSuccess
          }
          onClick={() => recheck.mutate()}
        >
          확인 대기 전체 다시 확인
        </button>
      </Can>
      {recheck.isSuccess && (
        <span role="status">
          {recheck.data.queued.toLocaleString('ko-KR')}건을 재확인 대기열에
          넣었습니다.
        </span>
      )}
      {recheck.isError && (
        <span role="alert">
          응답을 확인하지 못했습니다. 현재 상태를 다시 읽어 주세요.
        </span>
      )}
      {(recheck.isError || recheck.isSuccess) && (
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
  );
}
