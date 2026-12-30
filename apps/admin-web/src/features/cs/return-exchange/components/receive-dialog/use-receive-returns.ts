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
  canReceive,
  receiveOutcome,
  type ReceiveEntry,
  type ReceiveOutcome,
} from '../../receive-form';
import {
  boxAfterArrival,
  boxAfterShort,
  editBox,
  isReceivable,
  newBox,
  NOT_RECEIVED,
  readAgain,
  reopenBox,
  toCommand,
  UNKNOWN_RESULT,
  type Command,
  type ReadyBox,
  type ReceiveBox,
  type Warehouse,
} from './receive-box';
import { sentReceives } from './sent-receives';

export type ReceiveTarget = {
  id: string;
  orderNo: string;
  customerName: string | null;
  kind: CustomerReturnKind;
};

const HANGUL = /[가-힣]/;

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
        const sent = sentReceives.get(id);

        return [id, sent ? reopenBox(sent) : newBox()];
      })
    )
  );
  const latest = useRef(boxes);

  const patch = useCallback(
    (id: string, change: (box: ReceiveBox) => ReceiveBox) => {
      const sent = sentReceives.get(id);
      const next = change(sent ?? latest.current[id]);

      if (sent) {
        sentReceives.set(id, next);
      }

      latest.current = { ...latest.current, [id]: next };
      setBoxes(latest.current);
    },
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

        if (!canReceive(view.status)) {
          sentReceives.delete(id);
        }
      } catch {
        patch(id, (box) => ({ ...box, phase: 'failed' }));
      }
    },
    [patch, queryClient]
  );

  useEffect(() => {
    for (const { id } of targets) {
      patch(id, reopenBox);
      void read(id);
    }
  }, [patch, read, targets]);

  const reload = (id: string) => {
    patch(id, (box) => ({ ...box, phase: 'loading' }));
    void read(id);
  };

  const edit = (id: string, itemId: string, change: Partial<ReceiveEntry>) =>
    patch(id, (box) => editBox(box, itemId, change));

  const sendOne = async (
    id: string,
    box: ReadyBox,
    command: Command
  ): Promise<boolean> => {
    sentReceives.set(id, { ...box, command, error: null });
    patch(id, (current) => current);

    try {
      const arrived = command.arrival
        ? await arrival.mutateAsync({ id, body: command.arrival })
        : null;

      // 검수를 함께 받지 못하는 옛 core 는 도착만 적고 arrived 로 답한다
      if (command.inspection && (!arrived || arrived.status === 'arrived')) {
        if (arrived) {
          sentReceives.set(id, boxAfterArrival(box, arrived, command));
          patch(id, (current) => current);
        }

        await inspection.mutateAsync({ id, body: command.inspection });
      }

      const kept = command.inspection ? null : boxAfterShort(box);

      if (kept) {
        sentReceives.set(id, kept);
      } else {
        sentReceives.delete(id);
      }

      return true;
    } catch (error) {
      const { status, message } = parseServerError(error);

      if (isRejected(status)) {
        patch(id, (current) => ({
          ...current,
          command: null,
          error: HANGUL.test(message) ? message : NOT_RECEIVED,
        }));
        void queryClient.invalidateQueries({
          queryKey: customerReturnQueryKeys.receivingWarehouses(id),
        });
        await read(id);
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
  const retryable = receivable.filter(({ box }) => box.command);
  const retrying = !sendingIds && retryable.length > 0;
  const batch = sendingIds
    ? receivable.filter(({ id }) => sendingIds.includes(id))
    : retrying
      ? retryable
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
    if (open.some(({ id }) => boxes[id].command)) {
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
