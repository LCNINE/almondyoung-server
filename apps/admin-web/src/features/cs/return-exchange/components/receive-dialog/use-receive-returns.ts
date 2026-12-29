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
import type { CustomerReturnKind } from '@/lib/types/dto/customer-returns';
import {
  receiveOutcome,
  type ReceiveEntry,
  type ReceiveOutcome,
} from '../../receive-form';
import {
  canResume,
  editBox,
  isReceivable,
  newBox,
  readAgain,
  reopenBox,
  toCommand,
  UNKNOWN_RESULT,
  type Command,
  type ReadyBox,
  type ReceiveBox,
  type Warehouse,
} from './receive-box';
import { unresolvedReceives } from './unresolved-receives';

export type ReceiveTarget = {
  id: string;
  orderNo: string;
  customerName: string | null;
  kind: CustomerReturnKind;
};

function isRejected(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 408;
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
      targets.map(({ id }) => {
        const unresolved = unresolvedReceives.get(id);

        return [id, unresolved ? reopenBox(unresolved) : newBox()];
      })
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
        const unresolved = unresolvedReceives.get(id);

        if (unresolved && !canResume(unresolved, view)) {
          unresolvedReceives.delete(id);
        }

        patch(id, (box) => readAgain(box, view));
      } catch {
        patch(id, (box) => ({ ...box, phase: 'failed' }));
      }
    },
    [patch, queryClient]
  );

  useEffect(() => {
    for (const { id } of targets) {
      void read(id);
    }
  }, [read, targets]);

  const reload = (id: string) => {
    patch(id, (box) => ({ ...box, phase: 'loading' }));
    void read(id);
  };

  const edit = (id: string, itemId: string, change: Partial<ReceiveEntry>) =>
    patch(id, (box) => editBox(box, itemId, change));

  const sendOne = async (
    id: string,
    box: ReadyBox,
    first: Command
  ): Promise<boolean> => {
    let command = first;

    const keep = () => {
      unresolvedReceives.set(id, { ...box, command });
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
  const hasUnresolved = open.some(({ id }) => boxes[id].command);
  const retrying = !sendingIds && hasUnresolved;
  const batch = sendingIds
    ? receivable.filter(({ id }) => sendingIds.includes(id))
    : retrying
      ? receivable.filter(({ box }) => box.command)
      : receivable;

  const send = async (warehouseOf: (id: string) => Warehouse | null) => {
    if (inFlight.current) return;

    inFlight.current = true;
    setSendingIds(batch.map(({ id }) => id));

    const finished = [...finishedIds];
    let outcome: ReceiveOutcome = 'none';

    for (const { id, box } of batch) {
      const command = box.command ?? toCommand(box, warehouseOf(id));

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
    if (hasUnresolved) {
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
