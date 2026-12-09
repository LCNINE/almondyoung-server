'use client';

import type { ComponentProps } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { getServerDenyMessage } from '@/lib/api/server-error';
import type { CarrierTrackingItem } from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  useConfirmCarrierTracking,
  useRecheckCarrierTracking,
} from '@/lib/services/orders/carrier-tracking';
import { recheckResult } from './carrier-tracking-copy';

/** 한 송장에서 할 수 있는 일 — 다시 조회와 확인 기록 */
export function CarrierTrackingActions({
  item,
  onConfirm,
  buttonClassName,
}: {
  item: CarrierTrackingItem;
  onConfirm: (item: CarrierTrackingItem) => void;
  buttonClassName?: string;
}) {
  const recheck = useRecheckCarrierTracking();

  const run = async () => {
    try {
      const { items } = await recheck.mutateAsync(item.dispatchAttemptId);
      const result = recheckResult(
        item,
        items.find((row) => row.dispatchAttemptId === item.dispatchAttemptId),
        new Date()
      );
      toast[result.tone](result.text);
    } catch (error) {
      toast.error(getServerDenyMessage(error, '다시 조회하지 못했습니다.'));
    }
  };

  return (
    <>
      <Can run={useRecheckCarrierTracking}>
        <ActionButton
          className={buttonClassName}
          disabled={recheck.isPending}
          onClick={() => void run()}
        >
          {recheck.isPending ? '조회 중…' : '지금 다시 조회'}
        </ActionButton>
      </Can>
      {item.kind !== null && (
        <Can run={useConfirmCarrierTracking}>
          <ActionButton
            className={buttonClassName}
            onClick={() => onConfirm(item)}
          >
            확인 기록
          </ActionButton>
        </Can>
      )}
    </>
  );
}

function ActionButton({ className, ...props }: ComponentProps<'button'>) {
  if (className) {
    return <button type="button" className={className} {...props} />;
  }

  return <Button type="button" size="sm" variant="outline" {...props} />;
}
