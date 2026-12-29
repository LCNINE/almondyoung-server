'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useCustomerReturnReceivingWarehouses } from '@/lib/services/customer-returns';
import { cn } from '@/lib/utils/ui';
import { receiveOutcome, remainingQty, returnItems } from '../../receive-form';
import { doneText, submitText } from './receive-copy';
import { ReturnBox } from './return-box';
import type { ReceiveBox } from './receive-box';
import { useReceiveReturns, type ReceiveTarget } from './use-receive-returns';
import { WarehouseLine, type WarehouseChoice } from './warehouse-line';

const ACTION =
  'h-[34px] rounded-[3px] border border-[#ccc] bg-white px-4 text-[13px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#767676] disabled:hover:bg-white';
const PRIMARY =
  'border-[#0f4f94] bg-[#0f4f94] font-semibold text-white hover:bg-[#0a4b93] disabled:border-[#e3e3e3] disabled:bg-[#e3e3e3] disabled:text-[#666] disabled:hover:bg-[#e3e3e3]';

const needsWarehouse = ({ view }: ReceiveBox) =>
  view !== null &&
  returnItems(view).some((item) => remainingQty(view, item) > 0);

export function ReceiveDialog({
  targets,
  onReceived,
  onClose,
}: {
  targets: readonly ReceiveTarget[];
  onReceived: (id: string) => void;
  onClose: () => void;
}) {
  const [pickedWarehouses, setPickedWarehouses] = useState<
    Record<string, string>
  >({});

  const {
    open,
    batch,
    retrying,
    boxes,
    sending,
    edit,
    reload,
    send,
    refreshUnknown,
  } = useReceiveReturns(targets, onReceived, (outcome) => {
    toast.success(doneText(targets, outcome));
    onClose();
  });

  const openIds = open.map(({ id }) => id);
  const warehouseQueries = useCustomerReturnReceivingWarehouses(openIds);

  const choices = openIds.map((id, index): WarehouseChoice => {
    const query = warehouseQueries[index];
    const candidates = query.data ?? [];
    const frozen = boxes[id].command?.warehouse ?? null;
    const required = needsWarehouse(boxes[id]);
    const retry = () => void query.refetch();

    if (frozen) {
      return {
        status: 'ready',
        options: candidates.some((option) => option.id === frozen.id)
          ? candidates
          : [frozen],
        picked: frozen,
        required,
        retry,
      };
    }

    return {
      status: query.data ? 'ready' : query.isError ? 'failed' : 'loading',
      options: candidates,
      picked:
        candidates.length === 1
          ? candidates[0]
          : (candidates.find((option) => option.id === pickedWarehouses[id]) ??
            null),
      required,
      retry,
    };
  });

  const warehouseOf = (id: string) =>
    choices[openIds.indexOf(id)]?.picked ?? null;

  const shared =
    new Set(
      choices.map(({ status, options, picked }) =>
        JSON.stringify([
          status,
          options.map((option) => option.id),
          picked?.id ?? null,
        ])
      )
    ).size <= 1;

  const pickWarehouse = (ids: readonly string[], warehouseId: string) =>
    setPickedWarehouses((current) => ({
      ...current,
      ...Object.fromEntries(ids.map((id) => [id, warehouseId])),
    }));

  const outcomes = batch.map(({ box }) => receiveOutcome(box.view, box.form));

  const incomplete =
    openIds.some((id) => boxes[id].phase === 'loading') ||
    outcomes.includes('none') ||
    batch.some(({ id, box }) => needsWarehouse(box) && !warehouseOf(id));
  const blocked = sending || batch.length === 0 || (!retrying && incomplete);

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
