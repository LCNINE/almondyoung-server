'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { parseServerError } from '@/lib/api/server-error';
import {
  customerReturnDetailOptions,
  customerReturnQueryKeys,
  useRecordCustomerReturnArrival,
  useRecordCustomerReturnInspection,
} from '@/lib/services/customer-returns';
import type {
  CustomerReturnKind,
  CustomerReturnView,
  RecordCustomerReturnArrivalBody,
  RecordCustomerReturnInspectionBody,
} from '@/lib/types/dto/customer-returns';
import {
  arrivalItems,
  canReceive,
  editReceiveEntry,
  inspectionItems,
  isMissingClosed,
  receiveOutcome,
  returnItems,
  startReceiveForm,
  type ReceiveEntry,
  type ReceiveForm,
  type ReceiveOutcome,
} from '../../receive-form';
import { unresolvedReceives } from './unresolved-receives';

export type ReceiveTarget = {
  id: string;
  orderNo: string;
  customerName: string | null;
  kind: CustomerReturnKind;
};

type Command = {
  arrival: RecordCustomerReturnArrivalBody | null;
  inspection: RecordCustomerReturnInspectionBody | null;
};

export type ReceiveBox = {
  phase: 'loading' | 'failed' | 'ready';
  view: CustomerReturnView | null;
  form: ReceiveForm;
  idempotencyKey: string;
  error: string | null;
  command: Command | null;
};

export type ReadyBox = ReceiveBox & { view: CustomerReturnView };

const UNKNOWN_RESULT = '결과를 확인하지 못했어요. 다시 눌러 주세요';

const newBox = (): ReceiveBox => ({
  phase: 'loading',
  view: null,
  form: {},
  idempotencyKey: crypto.randomUUID(),
  error: null,
  command: null,
});

export function isReceivable(box: ReceiveBox): box is ReadyBox {
  return (
    box.phase === 'ready' && box.view !== null && canReceive(box.view.status)
  );
}

function isRejected(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

const receiptOf = (view: CustomerReturnView) =>
  JSON.stringify([
    isMissingClosed(view),
    returnItems(view).map((item) => [
      item.id,
      item.expectedQty,
      item.arrivedQty,
    ]),
  ]);

function readAgain(box: ReceiveBox, view: CustomerReturnView): ReceiveBox {
  const next: ReceiveBox = { ...box, phase: 'ready', view };

  if (!box.view) return { ...next, form: startReceiveForm(view) };

  if (receiptOf(box.view) === receiptOf(view)) return next;

  const form = Object.entries(box.form).reduce<ReceiveForm>(
    (kept, [id, { rejected, held }]) =>
      editReceiveEntry(view, kept, id, { received: 0, rejected, held }),
    {}
  );

  return { ...next, form, idempotencyKey: crypto.randomUUID() };
}

function toCommand(box: ReadyBox, warehouseId: string): Command {
  const items = arrivalItems(box.form);

  return {
    arrival:
      items.length > 0
        ? { warehouseId, items, idempotencyKey: box.idempotencyKey }
        : null,
    inspection:
      receiveOutcome(box.view, box.form) === 'short'
        ? null
        : { items: inspectionItems(box.view, box.form) },
  };
}

export function useReceiveReturns(
  targets: readonly ReceiveTarget[],
  onReceived: (id: string) => void,
  onDone: (outcome: ReceiveOutcome) => void
) {
  const queryClient = useQueryClient();
  const arrival = useRecordCustomerReturnArrival();
  const inspection = useRecordCustomerReturnInspection();
  const inFlight = useRef(false);
  const [sendingIds, setSendingIds] = useState<readonly string[] | null>(null);
  const [finishedIds, setFinishedIds] = useState<string[]>([]);
  const [boxes, setBoxes] = useState<Record<string, ReceiveBox>>(() =>
    Object.fromEntries(
      targets.map(({ id }) => [id, unresolvedReceives.get(id) ?? newBox()])
    )
  );

  const patch = useCallback(
    (id: string, change: (box: ReceiveBox) => ReceiveBox) =>
      setBoxes((current) => ({ ...current, [id]: change(current[id]) })),
    []
  );

  const read = useCallback(
    async (id: string) => {
      try {
        const view = await queryClient.fetchQuery({
          ...customerReturnDetailOptions(id),
          staleTime: 0,
        });
        patch(id, (box) => readAgain(box, view));
      } catch {
        patch(id, (box) => ({ ...box, phase: 'failed' }));
      }
    },
    [patch, queryClient]
  );

  useEffect(() => {
    for (const { id } of targets) {
      if (!unresolvedReceives.has(id)) {
        void read(id);
      }
    }
  }, [read, targets]);

  const reload = (id: string) => {
    patch(id, (box) => ({ ...box, phase: 'loading' }));
    void read(id);
  };

  const edit = (id: string, itemId: string, change: Partial<ReceiveEntry>) =>
    patch(id, (box) =>
      box.view
        ? { ...box, form: editReceiveEntry(box.view, box.form, itemId, change) }
        : box
    );

  const sendOne = async (
    id: string,
    box: ReadyBox,
    first: Command
  ): Promise<boolean> => {
    let command = first;

    const keep = () => {
      unresolvedReceives.set(id, { ...box, command, error: UNKNOWN_RESULT });
      patch(id, (current) => ({ ...current, command, error: null }));
    };

    keep();

    try {
      if (command.arrival) {
        await arrival.mutateAsync({ id, body: command.arrival });
        command = { ...command, arrival: null };
        keep();
      }

      if (command.inspection) {
        await inspection.mutateAsync({ id, body: command.inspection });
      }

      unresolvedReceives.delete(id);

      return true;
    } catch (error) {
      const { status, message } = parseServerError(error);

      if (isRejected(status)) {
        unresolvedReceives.delete(id);
        void queryClient.invalidateQueries({
          queryKey: customerReturnQueryKeys.receivingWarehouses(id),
        });
        await read(id);
        patch(id, (current) => ({
          ...current,
          command: null,
          error: message,
        }));
      } else {
        patch(id, (current) => ({ ...current, error: UNKNOWN_RESULT }));
      }

      return false;
    }
  };

  const open = targets.filter(({ id }) => !finishedIds.includes(id));
  const receivable = open.flatMap(({ id }) => {
    const box = boxes[id];

    return isReceivable(box) ? [{ id, box }] : [];
  });
  const unresolved = receivable.filter(({ box }) => box.command);
  const retrying = !sendingIds && unresolved.length > 0;
  const batch = sendingIds
    ? receivable.filter(({ id }) => sendingIds.includes(id))
    : retrying
      ? unresolved
      : receivable;

  const send = async (warehouseOf: (id: string) => string | null) => {
    if (inFlight.current) return;

    inFlight.current = true;
    setSendingIds(batch.map(({ id }) => id));

    const finished = [...finishedIds];
    let outcome: ReceiveOutcome = 'none';

    for (const { id, box } of batch) {
      const command = box.command ?? toCommand(box, warehouseOf(id) ?? '');

      if (await sendOne(id, box, command)) {
        outcome = receiveOutcome(box.view, box.form);
        finished.push(id);
        setFinishedIds([...finished]);
        onReceived(id);
      }
    }

    inFlight.current = false;
    setSendingIds(null);
    void queryClient.invalidateQueries({
      queryKey: customerReturnQueryKeys.lists,
    });

    if (finished.length === targets.length) {
      onDone(outcome);
    }
  };

  const refreshUnknown = () => {
    if (unresolved.length > 0) {
      void queryClient.invalidateQueries({
        queryKey: customerReturnQueryKeys.all,
      });
    }
  };

  return {
    open,
    batch,
    retrying,
    boxes,
    sending: sendingIds !== null,
    edit,
    reload,
    send,
    refreshUnknown,
  };
}
