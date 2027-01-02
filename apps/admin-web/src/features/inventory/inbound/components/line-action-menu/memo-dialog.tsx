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
import { useUpdateInboundLineMemo } from '@/lib/services/inventory';
import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';
import { toast } from 'sonner';
import { isCanceledLine } from '../../lib/receipt-text';

type Props = {
  line: InboundReceiptLineDto | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
};

export function MemoDialog({ line, open, refreshing = false, denied = null, onOpenChange }: Props) {
  const mutation = useUpdateInboundLineMemo();

  const handleOpenChange = (next: boolean) => {
    if (!mutation.isPending) onOpenChange(next);
  };

  const handleSubmit = async (memo: string) => {
    if (!line) return;
    if (memo.length > 255) {
      toast.error('메모는 255자 이하여야 합니다.');
      return;
    }
    try {
      await mutation.mutateAsync({ lineId: line.id, data: { memo } });
      toast.success('메모가 저장되었습니다.');
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : '메모 저장에 실패했습니다.');
    }
  };

  if (!line) return null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>메모 수정</DialogTitle>
        </DialogHeader>
        <MemoForm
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

function MemoForm({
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
  onSubmit: (memo: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const memo = draft ?? line.memo ?? '';
  const canceled = isCanceledLine(line);

  return (
    <>
      <div className="flex flex-col gap-2 py-2">
        <Label htmlFor={id}>메모 (최대 255자)</Label>
        <Input
          id={id}
          placeholder="메모를 입력하세요"
          value={memo}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={255}
        />
        <span className="text-right text-xs text-muted-foreground">{memo.length}/255</span>
        {canceled && (
          <p className="text-sm text-[#6b7280]">취소한 입고라 메모를 저장할 수 없어요</p>
        )}
        {denied && <p className="text-sm text-[#6b7280]">{denied}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={isPending} onClick={onCancel}>취소</Button>
        <Button onClick={() => onSubmit(memo)} disabled={isPending || refreshing || !!denied || canceled}>
          {isPending ? '저장 중…' : '저장'}
        </Button>
      </DialogFooter>
    </>
  );
}
