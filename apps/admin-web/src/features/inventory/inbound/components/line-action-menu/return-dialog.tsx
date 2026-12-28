'use client';

import { useId, useRef, useState } from 'react';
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
import { parseServerError } from '@/lib/api/server-error';
import { useReturnInbound } from '@/lib/services/inventory';
import { UNSURE_CLOSED } from '../../lib/receipt-line-cancel';
import {
  canResend,
  failureText,
  QuantityField,
  quantityOf,
  type LimitProps,
} from './quantity-field';

type Props = LimitProps & {
  line: { id: string; name: string | null } | null;
  warehouseId: string;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
  onReturned?: () => void;
  /** 그 사이 입고가 바뀌어 거절됐다 */
  onConflict?: () => void;
};

/** 닫으면 멱등 키까지 버린다. 다시 열면 새로 읽은 한도로 하는 새 작업이다 */
export function ReturnDialog({ line, open, ...props }: Props) {
  return line && open ? (
    <OpenedDialog key={line.id} line={line} {...props} />
  ) : null;
}

function OpenedDialog({
  line,
  warehouseId,
  refreshing = false,
  denied = null,
  onOpenChange,
  onReturned,
  onConflict,
  ...limitProps
}: Omit<Props, 'line' | 'open'> & { line: NonNullable<Props['line']> }) {
  const mutation = useReturnInbound();
  const unsure = useRef(false);

  const handleOpenChange = (next: boolean) => {
    if (mutation.isPending) return;
    if (unsure.current) toast.error(UNSURE_CLOSED);

    onOpenChange(next);
  };

  /** 같은 요청을 다시 보내도 되는 실패면 true */
  const handleSubmit = async (quantity: number, reason: string) => {
    try {
      await mutation.mutateAsync({
        lineId: line.id,
        quantity,
        reason: reason.trim() || undefined,
        expectedWarehouseId: warehouseId,
      });
      toast.success(`${quantity.toLocaleString('ko-KR')}개를 회송했어요`);
      onOpenChange(false);
      onReturned?.();

      return false;
    } catch (e: unknown) {
      toast.error(failureText(e, '회송하지 못했어요'));

      unsure.current = canResend(e);

      if (parseServerError(e).conflict) onConflict?.();

      return unsure.current;
    }
  };

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="rounded-lg text-[14px] text-[#222]"
      >
        <DialogHeader>
          <DialogTitle>회송</DialogTitle>
        </DialogHeader>
        <ReturnForm
          name={line.name}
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
  isPending,
  refreshing,
  denied,
  onCancel,
  onSubmit,
  ...limitProps
}: LimitProps & {
  name: string | null;
  isPending: boolean;
  refreshing: boolean;
  denied: string | null;
  onCancel: () => void;
  onSubmit: (quantity: number, reason: string) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false);
  const focused = useRef(false);
  const [reason, setReason] = useState('');
  const text = draft ?? String(limitProps.limit?.max ?? '');
  const quantity = quantityOf(text, limitProps.limit, unsure);
  const blocked =
    isPending || !!denied || quantity === null || (refreshing && !unsure);

  const submit = async () => {
    if (blocked || quantity === null) return;

    // 응답을 못 받으면 한도가 줄어들 수 있다. 다시 눌러도 같은 수량을 보낸다
    setDraft(text);
    setUnsure(await onSubmit(quantity, reason));
  };

  return (
    <form
      noValidate
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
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
        focused={focused}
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
          disabled={isPending || unsure}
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
