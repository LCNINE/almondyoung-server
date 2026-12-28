'use client';

import { useId, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReturnInbound } from '@/lib/services/inventory';
import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';
import { toast } from 'sonner';

type Props = {
  line: InboundReceiptLineDto | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
};

export function ReturnDialog({ line, open, refreshing = false, denied = null, onOpenChange }: Props) {
  const mutation = useReturnInbound();

  const handleOpenChange = (next: boolean) => {
    if (!mutation.isPending) onOpenChange(next);
  };

  const handleSubmit = async (quantity: number, reason: string) => {
    if (!line) return;
    try {
      await mutation.mutateAsync({ lineId: line.id, quantity, reason: reason.trim() || undefined });
      toast.success('회송이 처리되었습니다.');
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : '회송 처리에 실패했습니다.');
    }
  };

  if (!line) return null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>회송 처리</DialogTitle>
        </DialogHeader>
        <ReturnForm
          key={line.id}
          line={line}
          isPending={mutation.isPending}
          refreshing={refreshing}
          denied={denied}
          onCancel={() => handleOpenChange(false)}
          onSubmit={handleSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

function ReturnForm({
  line,
  isPending,
  refreshing,
  denied,
  onCancel,
  onSubmit,
}: {
  line: InboundReceiptLineDto;
  isPending: boolean;
  refreshing: boolean;
  denied: string | null;
  onCancel: () => void;
  onSubmit: (quantity: number, reason: string) => void;
}) {
  const id = useId();
  const [quantityText, setQuantityText] = useState('1');
  const [reason, setReason] = useState('');

  const blockedByPutaway = line.putawayFromOriginQty > 0;
  const availableQty = blockedByPutaway ? 0 : Math.max(0, line.quantity - line.returnedQty - line.canceledQty);
  const quantity = Number(quantityText);
  const valid = Number.isInteger(quantity) && quantity >= 1 && quantity <= availableQty;

  return (
    <>
      <div className="flex flex-col gap-4 py-2">
        {blockedByPutaway && (
          <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            이미 적치된 수량이 있어 회송할 수 없습니다. 적치를 먼저 되돌려 주세요.
          </p>
        )}
        <div className="text-sm text-muted-foreground">
          회송 가능 수량: <span className="font-medium text-foreground">{availableQty}</span>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-quantity`}>수량</Label>
          <Input
            id={`${id}-quantity`}
            type="number"
            min={1}
            max={availableQty}
            value={quantityText}
            onChange={(e) => setQuantityText(e.target.value)}
            disabled={blockedByPutaway}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-reason`}>회송 사유 (선택)</Label>
          <Input
            id={`${id}-reason`}
            placeholder="사유"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={255}
            disabled={blockedByPutaway}
          />
        </div>
        {denied && <p className="text-sm text-[#6b7280]">{denied}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={isPending} onClick={onCancel}>취소</Button>
        <Button
          onClick={() => onSubmit(quantity, reason)}
          disabled={isPending || refreshing || !!denied || !valid}
        >
          {isPending ? '처리 중…' : '회송'}
        </Button>
      </DialogFooter>
    </>
  );
}
