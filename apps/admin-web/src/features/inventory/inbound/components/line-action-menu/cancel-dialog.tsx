'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useCancelInbound,
  useCancelPurchaseOrderReceiptLine,
} from '@/lib/services/inventory';
import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';
import {
  cancelEffectText,
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  receiptLineCancelRoute,
  receiptLineCancelText,
  receiptLineName,
} from '../../lib/receipt-line-cancel';
import { QuantityField, quantityOf, type LimitProps } from './quantity-field';

type Props = LimitProps & {
  line: InboundReceiptLineDto | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
};

export function CancelDialog({
  line,
  open,
  refreshing = false,
  denied = null,
  onOpenChange,
  ...limitProps
}: Props) {
  const directMutation = useCancelInbound();
  const purchaseOrderMutation = useCancelPurchaseOrderReceiptLine();
  const isPending = directMutation.isPending || purchaseOrderMutation.isPending;

  const handleSubmit = async (quantity: number) => {
    if (!line) return;

    try {
      if (receiptLineCancelRoute(line.source) === 'purchase_order') {
        await purchaseOrderMutation.mutateAsync({
          receiptLineId: line.id,
          quantity,
        });
      } else {
        await directMutation.mutateAsync({ lineId: line.id, quantity });
      }

      toast.success(`${quantity.toLocaleString('ko-KR')}개를 취소했어요`);
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : '입고를 취소하지 못했어요');
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!isPending) onOpenChange(next);
  };

  if (!line) return null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="rounded-lg text-[14px] text-[#222]"
      >
        <DialogHeader>
          <DialogTitle>입고 취소</DialogTitle>
        </DialogHeader>
        <CancelForm
          key={line.id}
          line={line}
          isPending={isPending}
          refreshing={refreshing}
          denied={denied}
          onCancel={() => handleOpenChange(false)}
          onSubmit={handleSubmit}
          {...limitProps}
        />
      </DialogContent>
    </Dialog>
  );
}

function CancelForm({
  line,
  isPending,
  refreshing,
  denied,
  onCancel,
  onSubmit,
  ...limitProps
}: LimitProps & {
  line: InboundReceiptLineDto;
  isPending: boolean;
  refreshing: boolean;
  denied: string | null;
  onCancel: () => void;
  onSubmit: (quantity: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const name = receiptLineName(line);
  const { blocked, hint } = receiptLineCancelText(line);
  const fromShipment =
    receiptLineCancelRoute(line.source) === 'inbound_shipment';
  const text = draft ?? String(limitProps.limit?.max ?? '');
  const quantity =
    blocked || fromShipment ? null : quantityOf(text, limitProps.limit);

  const submit = () => {
    if (quantity === null) return;

    // 응답을 못 받으면 한도가 줄어들 수 있다. 다시 눌러도 같은 수량을 보낸다
    setDraft(text);
    onSubmit(quantity);
  };

  return (
    <>
      {name && (
        <p>
          <b>{name}</b>
        </p>
      )}
      {blocked && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-destructive">
          {blocked}
        </p>
      )}
      {hint && <p className="text-[#6b7280]">{hint}</p>}
      {fromShipment && (
        <p className="rounded-md bg-[#f4f4f5] px-3 py-2.5">
          {INBOUND_SHIPMENT_CANCEL_NOTICE}
        </p>
      )}
      {!blocked && !fromShipment && (
        <QuantityField
          {...limitProps}
          work="취소"
          value={text}
          disabled={isPending}
          onChange={setDraft}
        />
      )}
      {quantity !== null && (
        <p className="rounded-md bg-[#f4f4f5] px-3 py-2.5">
          {cancelEffectText(line.source, quantity)}
        </p>
      )}
      {denied && <p className="text-[#6b7280]">{denied}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={isPending} onClick={onCancel}>
          닫기
        </Button>
        <Button
          onClick={submit}
          disabled={isPending || refreshing || !!denied || quantity === null}
        >
          {isPending ? '처리 중…' : '입고 취소'}
        </Button>
      </DialogFooter>
    </>
  );
}
