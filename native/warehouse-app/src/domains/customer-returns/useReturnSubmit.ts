import { useRef, useState } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import {
  fetchReturn,
  isUncertainWrite,
  recordArrival,
  recordInspection,
} from './api';
import { afterArrival, arrivalBody, inspectionBody, type Tally } from './tally';
import {
  arrivalsInFlight,
  sentReturns,
  settleSent,
  type SentReturn,
  type SubmitStep,
} from './sentReturns';
import type { ReturnView } from './types';

export type SubmitPending =
  { stage: 'arrival'; then: 'inspect' | 'short' } | { stage: 'inspection' };

export type SubmitResult =
  | {
      kind: 'done';
      view: ReturnView;
      items: ReturnType<typeof inspectionBody>;
    }
  | { kind: 'short' }
  | { kind: 'uncertain' }
  | { kind: 'rejected'; error: unknown; latest: ReturnView | null }
  | { kind: 'ignored' };

function pendingOf(step: SubmitStep): SubmitPending {
  return step.stage === 'arrival'
    ? { stage: 'arrival', then: step.body.inspection ? 'inspect' : 'short' }
    : { stage: 'inspection' };
}

export function useReturnSubmit(
  opened: ReturnView,
  warehouseId: string,
  { remember = false }: { remember?: boolean } = {}
): {
  view: ReturnView;
  busy: boolean;
  pending: SubmitPending | null;
  submit(
    tally: Tally,
    then: 'inspect' | 'short',
    onArrived: (next: Tally) => void
  ): Promise<SubmitResult>;
  retry(onArrived: (next: Tally) => void): Promise<SubmitResult>;
} {
  const api = useApiClient();
  const [sent] = useState(() =>
    remember ? sentReturns.get(opened.id) : undefined
  );
  const [idempotencyKey] = useState(
    () =>
      sent?.idempotencyKey ??
      arrivalsInFlight.get(opened.id) ??
      crypto.randomUUID()
  );
  const [view, setView] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SubmitPending | null>(
    sent?.command ? pendingOf(sent.command) : null
  );
  const inFlight = useRef(false);
  const unresolved = useRef<SubmitStep | null>(sent?.command ?? null);

  const keep = (step: SubmitStep | null) => {
    unresolved.current = step;
    setPending(step && pendingOf(step));
  };

  const settle = (
    step: SubmitStep,
    change: (sent: SentReturn) => SentReturn | null
  ) => {
    if (remember) settleSent(opened.id, step, change);
  };

  const fail = async (
    error: unknown,
    step: SubmitStep
  ): Promise<SubmitResult> => {
    if (isUncertainWrite(error)) {
      keep(step);

      return { kind: 'uncertain' };
    }

    settle(step, (sent) => ({ ...sent, command: null }));

    try {
      return {
        kind: 'rejected',
        error,
        latest: await fetchReturn(api, view.id),
      };
    } catch {
      return { kind: 'rejected', error, latest: null };
    }
  };

  const send = async (
    first: SubmitStep,
    onArrived: (next: Tally) => void
  ): Promise<SubmitResult> => {
    inFlight.current = true;
    setBusy(true);
    keep(null);

    let step = first;

    if (remember) {
      sentReturns.set(opened.id, {
        view: step.stage === 'inspection' ? step.view : view,
        tally: step.tally,
        command: step,
        idempotencyKey:
          sentReturns.get(opened.id)?.idempotencyKey ?? idempotencyKey,
        warehouseId,
      });
    }

    try {
      if (step.stage === 'arrival') {
        let arrived: ReturnView;
        arrivalsInFlight.set(view.id, step.body.idempotencyKey);

        try {
          arrived = await recordArrival(api, view.id, step.body);
        } catch (error) {
          return await fail(error, step);
        } finally {
          if (arrivalsInFlight.get(view.id) === step.body.idempotencyKey)
            arrivalsInFlight.delete(view.id);
        }

        const items = step.body.inspection;

        if (items && arrived.status !== 'arrived') {
          settle(step, () => null);

          return { kind: 'done', view, items };
        }

        const next = afterArrival(step.tally);
        onArrived(next);
        setView(arrived);
        // 배포 전 core 는 도착에 실은 검수를 버린다
        const inspection: SubmitStep | null = items
          ? { stage: 'inspection', body: { items }, view: arrived, tally: next }
          : null;
        settle(step, (sent) => ({
          ...sent,
          view: arrived,
          tally: next,
          command: inspection,
          idempotencyKey: crypto.randomUUID(),
        }));
        if (!inspection) return { kind: 'short' };

        step = inspection;
      }

      try {
        await recordInspection(api, step.view.id, step.body);
      } catch (error) {
        return await fail(error, step);
      }

      settle(step, () => null);

      return { kind: 'done', view: step.view, items: step.body.items };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const submit = async (
    tally: Tally,
    then: 'inspect' | 'short',
    onArrived: (next: Tally) => void
  ): Promise<SubmitResult> => {
    if (inFlight.current || unresolved.current) return { kind: 'ignored' };

    const known = new Map(
      view.lines
        .flatMap((line) => line.items)
        .map((item) => [item.id, item.arrivedQty])
    );
    const items = arrivalBody(tally).map((item) => ({
      ...item,
      knownArrivedQty: known.get(item.customerReturnItemId),
    }));
    const inspection =
      then === 'inspect' ? inspectionBody(view, tally) : undefined;

    if (items.length > 0) {
      return send(
        {
          stage: 'arrival',
          body: {
            warehouseId,
            items,
            idempotencyKey,
            ...(inspection && { inspection }),
          },
          tally,
        },
        onArrived
      );
    }

    if (!inspection) return { kind: 'ignored' };

    return send(
      { stage: 'inspection', body: { items: inspection }, view, tally },
      onArrived
    );
  };

  const retry = async (
    onArrived: (next: Tally) => void
  ): Promise<SubmitResult> => {
    const step = unresolved.current;
    if (inFlight.current || !step) return { kind: 'ignored' };

    return send(step, onArrived);
  };

  return { view, busy, pending, submit, retry };
}
