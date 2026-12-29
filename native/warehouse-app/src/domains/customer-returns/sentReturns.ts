import type { recordArrival, recordInspection } from './api';
import { hasMarks, setMarksAside, type Tally } from './tally';
import type { ReturnView } from './types';

export type SubmitStep =
  | {
      stage: 'arrival';
      body: Parameters<typeof recordArrival>[2];
      then: 'inspect' | 'short';
      tally: Tally;
      onArrived: (next: Tally) => void;
    }
  | {
      stage: 'inspection';
      body: Parameters<typeof recordInspection>[2];
      view: ReturnView;
      tally: Tally;
    };

export interface SentReturn {
  view: ReturnView;
  tally: Tally;
  command: SubmitStep | null;
  idempotencyKey: string;
}

export const sentReturns = new Map<string, SentReturn>();

const receiptOf = (view: ReturnView) =>
  JSON.stringify([
    view.csResolution?.missing != null,
    view.lines
      .flatMap((line) => line.items)
      .map((item) => [item.id, item.expectedQty, item.arrivedQty]),
  ]);

export function readAgain(
  sent: SentReturn,
  view: ReturnView
): { sent: SentReturn; changed: boolean } {
  if (receiptOf(sent.view) === receiptOf(view))
    return { sent: { ...sent, view }, changed: false };

  return {
    sent: {
      view,
      tally: setMarksAside(view, sent.tally),
      command: null,
      idempotencyKey: crypto.randomUUID(),
    },
    changed: true,
  };
}

export function reopenSent(view: ReturnView) {
  const sent = sentReturns.get(view.id);
  if (!sent) return null;

  const again = readAgain(sent, view);
  sentReturns.set(view.id, again.sent);

  return again;
}

export function afterSentArrival(
  view: ReturnView,
  tally: Tally,
  command: SubmitStep | null
): SentReturn | null {
  if (!command && !hasMarks(tally)) return null;

  return { view, tally, command, idempotencyKey: crypto.randomUUID() };
}

export function settleSent(
  id: string,
  step: SubmitStep,
  change: (sent: SentReturn) => SentReturn | null
) {
  const sent = sentReturns.get(id);
  if (sent?.command?.body !== step.body) return;

  const next = change(sent);

  if (next) {
    sentReturns.set(id, next);
  } else {
    sentReturns.delete(id);
  }
}

export function keepTally(id: string, tally: Tally) {
  const sent = sentReturns.get(id);

  if (sent) {
    sentReturns.set(id, { ...sent, tally });
  }
}
