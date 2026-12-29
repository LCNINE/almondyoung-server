'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useCustomerReturnReceivingWarehouses } from '@/lib/services/customer-returns';
import { cn } from '@/lib/utils/ui';
import { receiveOutcome, remainingQty, returnItems } from '../../receive-form';
import { doneText, submitText } from './receive-copy';
import { ReturnBox } from './return-box';
import {
  isReceivable,
  useReceiveReturns,
  type ReceiveBox,
  type ReceiveTarget,
} from './use-receive-returns';
import { WarehouseLine, type WarehouseChoice } from './warehouse-line';

const ACTION =
  'h-[34px] rounded-[3px] border border-[#ccc] bg-white px-4 text-[13px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#767676] disabled:hover:bg-white';
const PRIMARY =
  'border-[#0f4f94] bg-[#0f4f94] font-semibold text-white hover:bg-[#0a4b93] disabled:border-[#e3e3e3] disabled:bg-[#e3e3e3] disabled:text-[#666] disabled:hover:bg-[#e3e3e3]';

/** 이미 다 도착한 반품은 검수만 보내므로 받을 창고가 없어도 된다 */
const needsWarehouse = ({ view }: ReceiveBox) =>
  view !== null &&
  returnItems(view).some((item) => remainingQty(view, item) > 0);

export function ReceiveDialog({
  targets,
  onClose,
}: {
  targets: readonly ReceiveTarget[];
  onClose: () => void;
}) {
  const [pickedWarehouses, setPickedWarehouses] = useState<
    Record<string, string>
  >({});

  const { open, boxes, sending, edit, reload, send, refreshUnknown } =
    useReceiveReturns(targets, (outcome) => {
      toast.success(doneText(targets, outcome));
      onClose();
    });

  const openIds = open.map(({ id }) => id);
  const warehouseQueries = useCustomerReturnReceivingWarehouses(openIds);

  const choices = openIds.map((id, index): WarehouseChoice => {
    const query = warehouseQueries[index];
    const options = query.data ?? [];
    const picked =
      options.length === 1
        ? options[0]
        : options.find((option) => option.id === pickedWarehouses[id]);

    return {
      status: query.data ? 'ready' : query.isError ? 'failed' : 'loading',
      options,
      value: picked?.id ?? '',
      required: needsWarehouse(boxes[id]),
      retry: () => void query.refetch(),
    };
  });

  const warehouseOf = (id: string) =>
    choices[openIds.indexOf(id)]?.value || null;

  const readingWarehouses = choices.some(({ status }) => status === 'loading');
  const shared =
    readingWarehouses ||
    new Set(
      choices.map(({ status, options }) =>
        JSON.stringify([status, options.map((option) => option.id)])
      )
    ).size <= 1;

  const pickWarehouse = (ids: readonly string[], warehouseId: string) =>
    setPickedWarehouses((current) => ({
      ...current,
      ...Object.fromEntries(ids.map((id) => [id, warehouseId])),
    }));

  const receivable = openIds.flatMap((id) => {
    const box = boxes[id];

    return isReceivable(box) ? [{ id, box }] : [];
  });
  const outcomes = receivable.map(({ box }) =>
    receiveOutcome(box.view, box.form)
  );

  const blocked =
    sending ||
    receivable.length === 0 ||
    openIds.some((id) => boxes[id].phase === 'loading') ||
    outcomes.includes('none') ||
    receivable.some(
      ({ id, box }) => !box.command && needsWarehouse(box) && !warehouseOf(id)
    );

  const close = () => {
    if (sending) return;

    refreshUnknown();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="top-[34px] block max-h-[calc(100dvh-68px)] translate-y-0 overflow-y-auto border-0 px-5 pt-[18px] pb-[22px] text-[13px] text-[#222] sm:max-w-[1050px]"
        onInteractOutside={(event) => event.preventDefault()}
      >
        <div className="mb-3.5 flex items-center justify-between">
          <DialogTitle className="text-[18px]">
            입고처리{open.length > 1 && ` ${open.length}건`}
          </DialogTitle>
          <button
            type="button"
            className={ACTION}
            disabled={sending}
            onClick={close}
          >
            닫기
          </button>
        </div>

        {shared && choices.length > 0 && (
          <WarehouseLine
            choice={{
              ...choices[0],
              ...(readingWarehouses && { status: 'loading', options: [] }),
              required: choices.some(({ required }) => required),
              retry: () => choices.forEach(({ retry }) => retry()),
            }}
            disabled={sending || openIds.some((id) => boxes[id].command)}
            onPick={(warehouseId) => pickWarehouse(openIds, warehouseId)}
          />
        )}

        {open.map((target, index) => (
          <ReturnBox
            key={target.id}
            target={target}
            box={boxes[target.id]}
            sending={sending}
            onEdit={(itemId, change) => edit(target.id, itemId, change)}
            onReload={() => reload(target.id)}
          >
            {!shared && (
              <WarehouseLine
                choice={choices[index]}
                disabled={sending || boxes[target.id].command !== null}
                onPick={(warehouseId) =>
                  pickWarehouse([target.id], warehouseId)
                }
              />
            )}
          </ReturnBox>
        ))}

        <div className="mt-[22px] flex justify-center gap-1.5">
          <button
            type="button"
            className={cn(ACTION, PRIMARY)}
            disabled={blocked}
            aria-busy={sending}
            onClick={() => void send(warehouseOf)}
          >
            {submitText(outcomes)}
          </button>
          <button
            type="button"
            className={ACTION}
            disabled={sending}
            onClick={close}
          >
            취소
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
