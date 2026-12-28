'use client';

import { useRef, useState } from 'react';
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
import type {
  InboundLineStateDto,
  InboundReceiptLineDto,
} from '@/lib/types/dto/inventory';
import {
  cancelEffectText,
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  receiptLineCancelRoute,
  receiptLineCancelText,
  receiptLineName,
} from '../../lib/receipt-line-cancel';
import {
  canResend,
  failureText,
  QuantityField,
  quantityOf,
  type LimitProps,
} from './quantity-field';

type Props = LimitProps & {
  line: InboundReceiptLineDto | null;
  /** 막는 까닭도 단건 상태로 판단한다. 아직 못 읽었으면 null */
  state: InboundLineStateDto | null;
  open: boolean;
  refreshing?: boolean;
  denied?: string | null;
  onOpenChange: (open: boolean) => void;
};

export function CancelDialog({
  line,
  state,
  open,
  refreshing = false,
  denied = null,
  onOpenChange,
  ...limitProps
}: Props) {
  const directMutation = useCancelInbound();
  const purchaseOrderMutation = useCancelPurchaseOrderReceiptLine();
  const isPending = directMutation.isPending || purchaseOrderMutation.isPending;

  /** 같은 요청을 다시 보내도 되는 실패면 true */
  const handleSubmit = async (quantity: number) => {
    if (!line) return false;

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

      return false;
    } catch (e: unknown) {
      toast.error(failureText(e, '입고를 취소하지 못했어요'));

      return canResend(e);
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
          state={state}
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
  state,
  isPending,
  refreshing,
  denied,
  onCancel,
  onSubmit,
  ...limitProps
}: LimitProps & {
  line: InboundReceiptLineDto;
  state: InboundLineStateDto | null;
  isPending: boolean;
  refreshing: boolean;
  denied: string | null;
  onCancel: () => void;
  onSubmit: (quantity: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false);
  const focused = useRef(false);
  const name = receiptLineName(line);
  const fromShipment =
    receiptLineCancelRoute(line.source) === 'inbound_shipment';
  const { blocked, hint } =
    state && !limitProps.limitError && !unsure && !fromShipment
      ? receiptLineCancelText(state)
      : { blocked: null, hint: null };
  const text = draft ?? String(limitProps.limit?.max ?? '');
  const quantity =
    blocked || fromShipment ? null : quantityOf(text, limitProps.limit, unsure);
  const disabled =
    isPending || !!denied || quantity === null || (refreshing && !unsure);

  const submit = async () => {
    if (disabled || quantity === null) return;

    // 응답을 못 받으면 한도가 줄어들 수 있다. 다시 눌러도 같은 수량을 보낸다
    setDraft(text);
    setUnsure(await onSubmit(quantity));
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
          unsure={unsure}
          focused={focused}
          value={text}
          disabled={isPending}
          onChange={setDraft}
        />
      )}
      {quantity !== null && !unsure && (
        <p className="rounded-md bg-[#f4f4f5] px-3 py-2.5">
          {cancelEffectText(line.source, quantity)}
        </p>
      )}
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
        <Button type="submit" disabled={disabled}>
          {isPending ? '처리 중…' : '입고 취소'}
        </Button>
      </DialogFooter>
    </form>
  );
}
