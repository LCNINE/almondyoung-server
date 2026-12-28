'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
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
import { useReturnInbound } from '@/lib/services/inventory';
import { isUnknown } from '../../../status/utils/delete-reason';
import {
  QuantityField,
  quantityOf,
  type LimitProps,
  type UnsureRequest,
} from './quantity-field';

type Props = LimitProps & {
  line: { id: string; name: string | null } | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
  onReturned?: () => void;
};

export function ReturnDialog({
  line,
  open,
  refreshing = false,
  denied = null,
  onOpenChange,
  onReturned,
  ...limitProps
}: Props) {
  const mutation = useReturnInbound();
  const [unsure, setUnsure] = useState<UnsureRequest | null>(null);

  const handleOpenChange = (next: boolean) => {
    if (!mutation.isPending) onOpenChange(next);
  };

  const handleSubmit = async (quantity: number, reason: string) => {
    if (!line) return;

    const request = {
      lineId: line.id,
      quantity,
      reason: reason.trim() || undefined,
    };

    try {
      await mutation.mutateAsync(request);
      setUnsure(null);
      toast.success(`${quantity.toLocaleString('ko-KR')}개를 회송했어요`);
      onOpenChange(false);
      onReturned?.();
    } catch (e: unknown) {
      const lost = isUnknown(e);

      setUnsure(lost ? request : null);

      if (lost) {
        toast.error('응답을 받지 못했어요');
      } else {
        toast.error(e instanceof Error ? e.message : '회송하지 못했어요');
      }
    }
  };

  if (!line) return null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="rounded-lg text-[14px] text-[#222]"
      >
        <DialogHeader>
          <DialogTitle>회송</DialogTitle>
        </DialogHeader>
        <ReturnForm
          key={line.id}
          name={line.name}
          unsure={unsure?.lineId === line.id ? unsure : null}
          isPending={mutation.isPending}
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

function ReturnForm({
  name,
  unsure,
  isPending,
  refreshing,
  denied,
  onCancel,
  onSubmit,
  ...limitProps
}: LimitProps & {
  name: string | null;
  unsure: UnsureRequest | null;
  isPending: boolean;
  refreshing: boolean;
  denied: string | null;
  onCancel: () => void;
  onSubmit: (quantity: number, reason: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(
    unsure && String(unsure.quantity)
  );
  const [reason, setReason] = useState(unsure?.reason ?? '');
  const text = draft ?? String(limitProps.limit?.max ?? '');
  const quantity = quantityOf(text, limitProps.limit, unsure);
  const resending = !!unsure && quantity === unsure.quantity;
  const blocked =
    isPending || !!denied || quantity === null || (refreshing && !resending);

  const submit = () => {
    if (blocked || quantity === null) return;

    // 응답을 못 받으면 한도가 줄어들 수 있다. 다시 눌러도 같은 수량을 보낸다
    setDraft(text);
    onSubmit(quantity, reason);
  };

  return (
    <form
      noValidate
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {name && (
        <p>
          <b>{name}</b>
        </p>
      )}
      <QuantityField
        {...limitProps}
        work="회송"
        unsure={unsure}
        value={text}
        disabled={isPending}
        onChange={setDraft}
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-reason`}>회송 사유 (선택)</Label>
        <Input
          id={`${id}-reason`}
          placeholder="사유"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={255}
          disabled={isPending || !!unsure}
        />
      </div>
      {denied && <p className="text-[#6b7280]">{denied}</p>}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={onCancel}
        >
          닫기
        </Button>
        <Button type="submit" disabled={blocked}>
          {isPending ? '처리 중…' : '회송'}
        </Button>
      </DialogFooter>
    </form>
  );
}
