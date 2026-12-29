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

export type ReceiveTarget = {
  id: string;
  orderNo: string;
  customerName: string | null;
  kind: CustomerReturnKind;
};

/** 아직 끝났는지 모르는 요청. 다시 누르면 이 본문 그대로 보낸다 */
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

/** 도착이 그사이 기록됐으면 남은 수량을 다시 채우고, 새 도착이 앞 도착의 재시도로 읽히지 않게 키를 바꾼다 */
function readAgain(box: ReceiveBox, view: CustomerReturnView): ReceiveBox {
  const next: ReceiveBox = { ...box, phase: 'ready', view };

  if (box.view && receiptOf(box.view) === receiptOf(view)) return next;

  const form = Object.entries(box.form).reduce(
    (filled, [id, { rejected, held }]) =>
      editReceiveEntry(view, filled, id, { rejected, held }),
    startReceiveForm(view)
  );

  return {
    ...next,
    form,
    idempotencyKey: box.view ? crypto.randomUUID() : box.idempotencyKey,
  };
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
  onDone: (outcome: ReceiveOutcome) => void
) {
  const queryClient = useQueryClient();
  const arrival = useRecordCustomerReturnArrival();
  const inspection = useRecordCustomerReturnInspection();
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [finishedIds, setFinishedIds] = useState<string[]>([]);
  const [boxes, setBoxes] = useState<Record<string, ReceiveBox>>(() =>
    Object.fromEntries(targets.map(({ id }) => [id, newBox()]))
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
    targets.forEach(({ id }) => void read(id));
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

  const sendOne = async (id: string, first: Command): Promise<boolean> => {
    let command = first;
    patch(id, (box) => ({ ...box, command, error: null }));

    try {
      if (command.arrival) {
        await arrival.mutateAsync({ id, body: command.arrival });
        command = { ...command, arrival: null };
        patch(id, (box) => ({ ...box, command }));
      }

      if (command.inspection) {
        await inspection.mutateAsync({ id, body: command.inspection });
      }

      return true;
    } catch (error) {
      const { status, message } = parseServerError(error);

      if (isRejected(status)) {
        await read(id);
        patch(id, (box) => ({ ...box, command: null, error: message }));
      } else {
        patch(id, (box) => ({ ...box, error: UNKNOWN_RESULT }));
      }

      return false;
    }
  };

  const send = async (warehouseOf: (id: string) => string | null) => {
    if (inFlight.current) return;

    inFlight.current = true;
    setSending(true);

    const finished = [...finishedIds];
    let outcome: ReceiveOutcome = 'none';

    for (const { id } of targets) {
      const box = boxes[id];

      if (finished.includes(id) || !isReceivable(box)) continue;

      const command = box.command ?? toCommand(box, warehouseOf(id) ?? '');

      if (await sendOne(id, command)) {
        outcome = receiveOutcome(box.view, box.form);
        finished.push(id);
        setFinishedIds([...finished]);
      }
    }

    inFlight.current = false;
    setSending(false);

    if (finished.length === targets.length) {
      onDone(outcome);
    }
  };

  const refreshUnknown = () => {
    if (
      Object.entries(boxes).some(
        ([id, box]) => box.command && !finishedIds.includes(id)
      )
    ) {
      void queryClient.invalidateQueries({
        queryKey: customerReturnQueryKeys.all,
      });
    }
  };

  return {
    open: targets.filter(({ id }) => !finishedIds.includes(id)),
    boxes,
    sending,
    edit,
    reload,
    send,
    refreshUnknown,
  };
}
