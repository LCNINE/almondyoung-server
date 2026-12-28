'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCancelInbound, useCancelPurchaseOrderReceiptLine } from '@/lib/services/inventory';
import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';
import { toast } from 'sonner';
import {
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  receiptLineCancelRoute,
  receiptLineCancelText,
} from '../../lib/receipt-line-cancel';

type Props = {
  line: InboundReceiptLineDto | null;
  source: InboundReceiptLineDto['source'] | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
};

export function CancelDialog({ line, source, open, refreshing = false, denied = null, onOpenChange }: Props) {
  const directMutation = useCancelInbound();
  const purchaseOrderMutation = useCancelPurchaseOrderReceiptLine();
  const isPending = directMutation.isPending || purchaseOrderMutation.isPending;

  const route = receiptLineCancelRoute(source);
  const text = line ? receiptLineCancelText({ ...line, source: source ?? line.source }) : null;
  const blockedByAction = !!text?.blocked;

  const handleSubmit = async () => {
    if (!line || route === 'inbound_shipment') return;
    try {
      if (route === 'purchase_order') {
        await purchaseOrderMutation.mutateAsync({ receiptLineId: line.id });
      } else {
        await directMutation.mutateAsync({ lineId: line.id, quantity: line.quantity });
      }
      toast.success('입고가 취소되었습니다.');
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : '입고 취소에 실패했습니다.');
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!isPending) onOpenChange(next);
  };

  if (!line || !text) return null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>입고 취소</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2 py-2">
          <p className="text-sm">
            <strong>{text.subject}</strong> 입고를 취소할까요?
          </p>
          {text.effect && <p className="text-sm text-muted-foreground">{text.effect}</p>}
          {text.blocked && (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{text.blocked}</p>
          )}
          {text.hint && <p className="text-sm text-[#6b7280]">{text.hint}</p>}
          {route === 'inbound_shipment' && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm">{INBOUND_SHIPMENT_CANCEL_NOTICE}</p>
          )}
          {denied && <p className="text-sm text-[#6b7280]">{denied}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => handleOpenChange(false)}>닫기</Button>
          <Button
            onClick={handleSubmit}
            disabled={isPending || refreshing || !!denied || blockedByAction || route === 'inbound_shipment'}
          >
            {isPending ? '처리 중…' : '입고 취소'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
