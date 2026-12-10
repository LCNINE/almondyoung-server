'use client';

import type { MouseEvent } from 'react';
import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { CanOpen } from '@/components/auth/can';
import { LIST_LINK } from '@/components/common/list-styles';
import { fulfillmentDetailHref } from '@/features/order/fulfillments/template/detail-href';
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
  ReserveShortageView,
  arrivalLabel,
  SHORTAGE_CONSOLIDATED_LABEL,
  SHORTAGE_WAITING_LABEL,
  shortageActionKind,
  splitUnreservedErrorText,
} from '@/lib/api/domains/orders/order-progress.shape';
import { parseServerError } from '@/lib/api/server-error';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useSplitUnreservedShipment } from '@/lib/services/orders/mutations';

/**
 * 예약 줄의 있는 것 먼저 — 예약된 몫은 그대로 보내고 모자란 몫만 새 상자로 뗀다.
 * 합포장은 다른 주문 라인이 섞여 있어 출고주문 상세에서만 나누고, 예약된 몫이 없으면 입고를 기다릴 뿐이다.
 */
export function ShortageSplitAction(props: {
  shortage: ReserveShortageView;
  fulfillmentOrderId?: string | null;
  className?: string;
}) {
  const { shortage, fulfillmentOrderId } = props;
  const split = useSplitUnreservedShipment();
  const canSplit = usePermissionCheck().canRun(useSplitUnreservedShipment);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  // 다이얼로그를 열 때 한 번 정한다 — 응답을 못 받고 다시 눌러도 같은 키라 서버가 한 번만 나눈다
  const [idempotencyKey, setIdempotencyKey] = useState('');
  // 다이얼로그는 포털이어도 React 트리로는 이 span 의 자손이라 클릭이 표 행으로 버블된다
  const stop = (e: MouseEvent) => e.stopPropagation();

  const today = kstToday();
  const kind = shortageActionKind(shortage);
  if (kind === 'consolidated') {
    if (!fulfillmentOrderId) {
      return (
        <span className="text-xs text-muted-foreground">
          {SHORTAGE_CONSOLIDATED_LABEL}
        </span>
      );
    }

    return (
      <CanOpen
        screen="/order/fulfillments"
        fallback={
          <span className="text-xs text-muted-foreground">
            {SHORTAGE_CONSOLIDATED_LABEL}
          </span>
        }
      >
        <Link
          target="_blank"
          rel="noopener noreferrer"
          className={LIST_LINK}
          href={fulfillmentDetailHref(fulfillmentOrderId, shortage.shipmentId)}
          onClick={stop}
        >
          {SHORTAGE_CONSOLIDATED_LABEL}
        </Link>
      </CanOpen>
    );
  }

  if (kind === 'waiting') {
    return (
      <CanOpen
        screen="/inventory/inbound"
        fallback={
          <span className="text-xs text-muted-foreground">입고 대기</span>
        }
      >
        <Link
          target="_blank"
          rel="noopener noreferrer"
          className={LIST_LINK}
          href="/inventory/inbound"
          onClick={stop}
        >
          {SHORTAGE_WAITING_LABEL}
        </Link>
      </CanOpen>
    );
  }

  // 나누기 권한이 없으면 버튼을 그리지 않는다(상태 문구는 위에서 이미 보였다)
  if (!canSplit) return null;

  const submit = () => {
    if (!reason.trim()) {
      toast.error('사유를 입력하세요.');
      return;
    }
    split.mutate(
      {
        shipmentId: shortage.shipmentId,
        data: {
          expectedManifestVersion: shortage.manifestVersion,
          reason: reason.trim(),
        },
        idempotencyKey,
      },
      {
        onSuccess: () => {
          setOpen(false);
          toast.success('있는 것만 먼저 보냅니다.');
        },
        onError: (error) => {
          const parsed = parseServerError(error, '나누지 못했습니다.');
          // 409 는 행이 낡았다는 뜻 — 훅이 목록을 다시 읽으니 대화상자는 닫는다
          if (parsed.conflict) setOpen(false);
          toast.error(splitUnreservedErrorText(parsed.code, parsed.message));
        },
      }
    );
  };

  return (
    <span className="inline-flex" onClick={stop}>
      <Button
        variant="outline"
        size="sm"
        className={props.className ?? 'h-7 px-2 text-xs'}
        onClick={() => {
          setReason('');
          setIdempotencyKey(crypto.randomUUID());
          setOpen(true);
        }}
      >
        있는 것 먼저
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>있는 것 먼저 보내기</DialogTitle>
          </DialogHeader>
          <ul className="space-y-1 text-sm">
            {shortage.items.map((item) => (
              <li key={item.skuId} className="flex justify-between gap-3">
                <span>{item.skuName}</span>
                <span className="tabular-nums">
                  {item.shortQty.toLocaleString('ko-KR')}개
                  {arrivalLabel(item.expectedArrival, today) && (
                    <span className="ml-2 text-muted-foreground">
                      {arrivalLabel(item.expectedArrival, today)}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            위 품목은 새 상자로 떼어 두고, 나머지만 먼저 보냅니다.
          </p>
          <div className="space-y-1">
            <Label>사유 (필수)</Label>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              닫기
            </Button>
            <Button
              disabled={split.isPending || !reason.trim()}
              onClick={submit}
            >
              {split.isPending ? '요청 중...' : '나눠 보내기'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
