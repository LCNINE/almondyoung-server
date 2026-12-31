'use client';

import Link from 'next/link';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  csCancelHref,
  refundWaitText,
  refundWaitUnstopped,
  useCheckRefundWait,
  useRefundWait,
  useReleaseRefundWait,
} from '@/lib/services/wallet';

export function RefundWaitNotice({ intentId }: { intentId: string }) {
  const { data: wait, isError, refetch } = useRefundWait(intentId);
  const check = useCheckRefundWait(intentId);
  const release = useReleaseRefundWait(intentId);
  const { canRun } = usePermissionCheck();

  if (isError) {
    return (
      <div role="alert" className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        <p>환불 때문에 출고를 멈춘 주문인지 확인하지 못했어요.</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          다시 확인
        </Button>
      </div>
    );
  }
  const text = wait ? refundWaitText(wait) : null;
  if (!wait || !text) return null;

  const pending = check.isPending || release.isPending;
  const run = async (action: typeof check, done?: string) => {
    try {
      await action.mutateAsync();
      if (done) toast.success(done);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '처리하지 못했어요. 다시 눌러 주세요.');
    }
  };

  return (
    <section
      aria-label="환불 대기 상태"
      className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
    >
      <p className="font-semibold">{text.title}</p>
      <p>{text.body}</p>
      {refundWaitUnstopped(wait).map((line) => (
        <p key={line} className="font-medium text-red-700">
          {line}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        {wait.outcome === null &&
          wait.runningBatches.map((batch) => (
            <Button key={batch.id} asChild size="sm" variant="outline">
              <Link href={`/order/outbound-batches?batchId=${encodeURIComponent(batch.id)}`}>
                배치 {batch.batchNumber} 열기
              </Link>
            </Button>
          ))}
        <Button asChild size="sm" variant="outline">
          <Link href={csCancelHref(wait.salesOrderId)}>CS에서 주문 보기</Link>
        </Button>
        {wait.outcome === null && canRun(useCheckRefundWait) && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(check)}>
            지금 확인
          </Button>
        )}
        {text.canRelease && canRun(useReleaseRefundWait) && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void run(release, '출고 보류를 풀었어요.')}
          >
            환불 안 함, 보류 풀기
          </Button>
        )}
      </div>
    </section>
  );
}
