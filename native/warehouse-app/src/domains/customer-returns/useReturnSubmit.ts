import { useRef, useState } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import {
  fetchReturn,
  isUncertainWrite,
  recordArrival,
  recordInspection,
} from './api';
import { afterArrival, arrivalBody, inspectionBody, type Tally } from './tally';
import type { ReturnView } from './types';

type ArrivalBody = Parameters<typeof recordArrival>[2];
type InspectionBody = Parameters<typeof recordInspection>[2];

type Step =
  | {
      stage: 'arrival';
      body: ArrivalBody;
      then: 'inspect' | 'short';
      tally: Tally;
      onArrived: (next: Tally) => void;
    }
  | { stage: 'inspection'; body: InspectionBody; view: ReturnView };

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

const arrivalsInFlight = new Map<string, string>();

function pendingOf(step: Step): SubmitPending {
  return step.stage === 'arrival'
    ? { stage: 'arrival', then: step.then }
    : { stage: 'inspection' };
}

export function useReturnSubmit(
  opened: ReturnView,
  warehouseId: string
): {
  view: ReturnView;
  busy: boolean;
  pending: SubmitPending | null;
  submit(
    tally: Tally,
    then: 'inspect' | 'short',
    onArrived: (next: Tally) => void
  ): Promise<SubmitResult>;
  retry(): Promise<SubmitResult>;
} {
  const api = useApiClient();
  const [idempotencyKey] = useState(
    () => arrivalsInFlight.get(opened.id) ?? crypto.randomUUID()
  );
  const [view, setView] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SubmitPending | null>(null);
  const inFlight = useRef(false);
  const unresolved = useRef<Step | null>(null);

  const keep = (step: Step | null) => {
    unresolved.current = step;
    setPending(step && pendingOf(step));
  };

  const fail = async (error: unknown, step: Step): Promise<SubmitResult> => {
    if (isUncertainWrite(error)) {
      keep(step);

      return { kind: 'uncertain' };
    }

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

  const send = async (first: Step): Promise<SubmitResult> => {
    inFlight.current = true;
    setBusy(true);
    keep(null);

    let step = first;

    try {
      if (step.stage === 'arrival') {
        let arrived: ReturnView;
        arrivalsInFlight.set(view.id, step.body.idempotencyKey);

        try {
          arrived = await recordArrival(api, view.id, step.body);
        } catch (error) {
          return await fail(error, step);
        } finally {
          arrivalsInFlight.delete(view.id);
        }

        const next = afterArrival(step.tally);
        step.onArrived(next);
        setView(arrived);
        if (step.then === 'short') return { kind: 'short' };

        step = {
          stage: 'inspection',
          body: { items: inspectionBody(arrived, next) },
          view: arrived,
        };
      }

      try {
        await recordInspection(api, step.view.id, step.body);
      } catch (error) {
        return await fail(error, step);
      }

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

    const items = arrivalBody(tally);

    if (items.length > 0) {
      return send({
        stage: 'arrival',
        body: { warehouseId, items, idempotencyKey },
        then,
        tally,
        onArrived,
      });
    }

    if (then === 'short') return { kind: 'ignored' };

    return send({
      stage: 'inspection',
      body: { items: inspectionBody(view, tally) },
      view,
    });
  };

  const retry = async (): Promise<SubmitResult> => {
    if (inFlight.current || !unresolved.current) return { kind: 'ignored' };

    return send(unresolved.current);
  };

  return { view, busy, pending, submit, retry };
}
