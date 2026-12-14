'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { usePermissionCheck } from '@/hooks/use-permission';
import { usePurchaseOrderInspections, useSetSupplierNotification } from '@/lib/services/inventory';
import { useStaffNames } from '@/lib/services/users/queries';
import type { PurchaseOrderInspectionDto } from '@/lib/types/dto/inventory';
import { HANDLING_LABELS, REASON_LABELS, supplierMessage } from '../../discrepancy';

const TIME = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

function Inspection({
  poId,
  inspection,
  nameOf,
}: {
  poId: string;
  inspection: PurchaseOrderInspectionDto;
  nameOf: (id: string | null) => string;
}) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const notify = useSetSupplierNotification();
  const message = supplierMessage(poId, inspection);

  const copy = async () => {
    setShown(true);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      toast.error('복사하지 못했어요. 아래 문구를 직접 복사해 주세요.');
    }
  };

  const mark = (notified: boolean) =>
    notify.mutate(
      { poId, inspectionId: inspection.id, notified },
      { onError: (e) => toast.error(e instanceof Error ? e.message : '저장하지 못했어요.') }
    );

  return (
    <div className="space-y-2">
      <p className="text-right text-xs text-muted-foreground">
        {TIME.format(new Date(inspection.inspectedAt))} · 검수자 {nameOf(inspection.inspectedBy)}
      </p>
      <table className="w-full overflow-hidden rounded-md border text-[13px]">
        <thead className="bg-muted/40 text-left text-muted-foreground">
          <tr>
            <th scope="col" className="w-[34%] px-2.5 py-2 font-medium">품목</th>
            <th scope="col" className="w-[12%] px-2.5 py-2 font-medium">구분</th>
            <th scope="col" className="w-[10%] px-2.5 py-2 font-medium">수량</th>
            <th scope="col" className="px-2.5 py-2 font-medium">사유 · 처리</th>
          </tr>
        </thead>
        <tbody>
          {inspection.discrepancies.map((d, i) => (
            <tr key={`${d.skuId}-${d.reason}-${i}`} className="border-t align-top">
              <td className="px-2.5 py-2">{d.skuName}</td>
              <td className="px-2.5 py-2 font-semibold text-destructive">{d.kind === 'short' ? '부족' : '초과'}</td>
              <td className="px-2.5 py-2 font-semibold">{d.quantity}</td>
              <td className="px-2.5 py-2">
                {REASON_LABELS[d.reason]}
                <div className="text-xs text-muted-foreground">{HANDLING_LABELS[d.reason]}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={copy}>
          전달 문구 복사
        </Button>
        {inspection.supplierNotifiedAt ? (
          <>
            <span className="text-[13px] font-semibold text-green-600">
              전달함 · {TIME.format(new Date(inspection.supplierNotifiedAt))} · {nameOf(inspection.supplierNotifiedBy)}
            </span>
            <Can run={useSetSupplierNotification}>
              <button
                type="button"
                className="text-xs text-muted-foreground underline"
                disabled={notify.isPending}
                onClick={() => mark(false)}
              >
                되돌리기
              </button>
            </Can>
          </>
        ) : (
          <Can run={useSetSupplierNotification}>
            <Button size="sm" disabled={notify.isPending} onClick={() => mark(true)}>
              발주처에 전달함
            </Button>
          </Can>
        )}
        {copied ? <span className="text-xs text-muted-foreground">복사했어요</span> : null}
      </div>
      {shown ? (
        <pre className="whitespace-pre-wrap rounded-md border bg-muted/30 px-3 py-2.5 font-sans text-xs leading-relaxed">
          {message}
        </pre>
      ) : null}
    </div>
  );
}

/** 발주 상세의 검수 차이 — 차이가 있는 검수만, 최신 먼저 */
export function InspectionDiscrepancies({ poId }: { poId: string }) {
  const { data } = usePurchaseOrderInspections(poId);
  const { can } = usePermissionCheck();
  const inspections = (data ?? []).filter((inspection) => inspection.discrepancies.length > 0);
  const { data: staffNames } = useStaffNames(
    inspections.flatMap((inspection) => [inspection.inspectedBy ?? '', inspection.supplierNotifiedBy ?? '']),
    { enabled: can(['iam.staff_name.read']) && inspections.length > 0 }
  );

  if (inspections.length === 0) return null;

  const nameOf = (id: string | null) => (id ? (staffNames?.get(id) ?? '알 수 없음') : '알 수 없음');

  return (
    <section className="space-y-3">
      <div>
        <p className="text-xs font-semibold uppercase text-muted-foreground">검수 차이</p>
        <p className="mt-1 text-[13px] text-muted-foreground">
          현장 검수에서 예정과 다르게 센 품목입니다. 발주처에 직접 연락해 처리하세요.
        </p>
      </div>
      {inspections.map((inspection) => (
        <Inspection key={inspection.id} poId={poId} inspection={inspection} nameOf={nameOf} />
      ))}
    </section>
  );
}
