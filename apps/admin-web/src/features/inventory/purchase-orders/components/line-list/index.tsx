'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type {
  PurchaseOrderDto,
  PurchaseOrderLineDto,
  PurchaseOrderLineStatus,
} from '@/lib/types/dto/inventory';
import {
  canEditExpectedArrival,
  canExecuteLines,
  canShortClose,
  formatLineReceiving,
  isLineExecutable,
  sortLinesForExecution,
  toCalendarDate,
} from '../../line-execution-model';
import { OrderLineDialog } from '../line-execution/order-dialog';
import { MarkLineUnavailableDialog } from '../line-execution/unavailable-dialog';
import { ShortCloseLineDialog } from '../line-execution/short-close-dialog';
import { ExpectedArrivalDialog } from '../line-execution/expected-arrival-dialog';
import {
  useMarkPurchaseOrderLineUnavailable,
  useOrderPurchaseOrderLine,
  useShortClosePurchaseOrderLine,
  useUpdatePurchaseOrderLineExpectedArrival,
} from '@/lib/services/inventory';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useStaffNames } from '@/lib/services/users/queries';
import { lineDiscrepancyText } from '../../discrepancy';

const LINE_STATUS_LABELS: Record<PurchaseOrderLineStatus, string> = {
  requested: '요청됨',
  ordered: '발주됨',
  unavailable: '불가',
};

const LINE_STATUS_VARIANTS: Record<
  PurchaseOrderLineStatus,
  'outline' | 'secondary' | 'destructive'
> = {
  requested: 'outline',
  ordered: 'secondary',
  unavailable: 'destructive',
};

type LineAction = 'order' | 'unavailable' | 'short-close' | 'expected-arrival';

export function PurchaseOrderLineList({ po }: { po: PurchaseOrderDto }) {
  const [activeLine, setActiveLine] = useState<PurchaseOrderLineDto | null>(
    null
  );
  const [activeAction, setActiveAction] = useState<LineAction | null>(null);
  const { can, canRun } = usePermissionCheck();
  const { data: staffNames, isLoading: staffNamesLoading } = useStaffNames(
    po.lines.map((line) => line.orderedBy ?? ''),
    { enabled: can(['iam.staff_name.read']) }
  );

  const openAction = (line: PurchaseOrderLineDto, action: LineAction) => {
    setActiveLine(line);
    setActiveAction(action);
  };

  const closeAction = () => {
    setActiveLine(null);
    setActiveAction(null);
  };

  if (po.lines.length === 0) {
    return <p className="text-sm text-muted-foreground">라인 없음</p>;
  }

  // received/cancelled 는 canExecuteLines 가 항상 false 라 모든 라인의 [실행][불가]
  // 버튼이 사라진다 — 남은 requested 라인이 있으면 왜 못 건드리는지 이유를 알려준다.
  // 상태별로 문구를 가른다 — cancelled 에는 "입고가 완료된 발주라" 가 맞지 않는다
  // (최종 전체 리뷰 발견 I1 덤).
  const showClosedNotice =
    !canExecuteLines(po.status) &&
    po.lines.some((line) => line.status === 'requested');

  return (
    <>
      {showClosedNotice && (
        <p className="mb-2 text-sm text-muted-foreground">
          {po.status === 'cancelled'
            ? '취소된 발주라 남은 요청 라인을 실행할 수 없습니다.'
            : '입고가 완료된 발주라 남은 요청 라인을 실행할 수 없습니다.'}
        </p>
      )}
      <div className="space-y-2">
        {sortLinesForExecution(po.lines).map((line) => (
          <div key={line.skuId} className="rounded-md border p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">
                    {line.sku?.name ?? line.skuId}
                  </span>
                  <Badge
                    variant={LINE_STATUS_VARIANTS[line.status]}
                    className="text-xs"
                  >
                    {LINE_STATUS_LABELS[line.status]}
                  </Badge>
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground">
                  <span>
                    요청 {line.quantity}
                    {line.orderedQty != null && ` → 실발주 ${line.orderedQty}`}
                    {formatLineReceiving(line) &&
                      ` · ${formatLineReceiving(line)}`}
                    {line.expectedArrival &&
                      ` · 도착예정 ${toCalendarDate(line.expectedArrival)}`}
                  </span>
                  {line.unitPrice != null && (
                    <span>단가 {line.unitPrice.toLocaleString('ko-KR')}원</span>
                  )}
                </div>

                {lineDiscrepancyText(
                  line.skuId,
                  po.discrepancySummary?.current
                ) && (
                  <span className="text-xs text-destructive">
                    검수 차이:{' '}
                    {lineDiscrepancyText(
                      line.skuId,
                      po.discrepancySummary?.current
                    )}
                  </span>
                )}
                {line.unavailableReason && (
                  <span className="text-xs text-destructive">
                    사유: {line.unavailableReason}
                  </span>
                )}
                {line.orderedAt && (
                  <span className="text-xs text-muted-foreground">
                    {new Date(line.orderedAt).toLocaleString('ko-KR')}
                    {line.orderedBy &&
                      ` · 처리자 ${staffNames?.get(line.orderedBy) ?? (staffNamesLoading ? '…' : '알 수 없음')}`}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap justify-end gap-1">
                {isLineExecutable(po.status, line) && (
                  <>
                    {canRun(useOrderPurchaseOrderLine) && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openAction(line, 'order')}
                      >
                        실행
                      </Button>
                    )}
                    {canRun(useMarkPurchaseOrderLineUnavailable) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => openAction(line, 'unavailable')}
                      >
                        불가
                      </Button>
                    )}
                  </>
                )}
                {canEditExpectedArrival(po.status, line) &&
                  canRun(useUpdatePurchaseOrderLineExpectedArrival) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openAction(line, 'expected-arrival')}
                    >
                      예정일 수정
                    </Button>
                  )}
                {canShortClose(po.status, line) &&
                  canRun(useShortClosePurchaseOrderLine) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openAction(line, 'short-close')}
                    >
                      잔량 포기
                    </Button>
                  )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <OrderLineDialog
        po={po}
        line={activeLine}
        open={activeAction === 'order'}
        onOpenChange={(o) => {
          if (!o) closeAction();
        }}
      />
      <MarkLineUnavailableDialog
        po={po}
        line={activeLine}
        open={activeAction === 'unavailable'}
        onOpenChange={(o) => {
          if (!o) closeAction();
        }}
      />
      <ExpectedArrivalDialog
        po={po}
        line={activeLine}
        open={activeAction === 'expected-arrival'}
        onOpenChange={(o) => {
          if (!o) closeAction();
        }}
      />
      <ShortCloseLineDialog
        po={po}
        line={activeLine}
        open={activeAction === 'short-close'}
        onOpenChange={(o) => {
          if (!o) closeAction();
        }}
      />
    </>
  );
}
