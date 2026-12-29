import type { recordArrival, recordInspection } from './api';
import { setMarksAside, startTally, type Tally } from './tally';
import type { ReturnView } from './types';

export type SubmitStep =
  | {
      stage: 'arrival';
      body: Parameters<typeof recordArrival>[2];
      tally: Tally;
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
  warehouseId: string;
}

export const sentReturns = new Map<string, SentReturn>();

export const arrivalsInFlight = new Map<string, string>();

export function forgetReturns() {
  sentReturns.clear();
  arrivalsInFlight.clear();
}

const receiptOf = (view: ReturnView) =>
  JSON.stringify([
    view.csResolution?.missing != null,
    view.lines
      .flatMap((line) => line.items)
      .map((item) => [item.id, item.expectedQty, item.arrivedQty]),
  ]);

export const isSameReceipt = (a: ReturnView, b: ReturnView) =>
  receiptOf(a) === receiptOf(b);

export function readAgain(
  sent: SentReturn,
  view: ReturnView
): { sent: SentReturn; changed: boolean } {
  if (isSameReceipt(sent.view, view))
    return { sent: { ...sent, view }, changed: false };

  return {
    sent: {
      ...sent,
      view,
      tally: setMarksAside(view, sent.tally),
      command: null,
      idempotencyKey: crypto.randomUUID(),
    },
    changed: true,
  };
}

export function leaveReturn(sent: SentReturn): SentReturn {
  if (sent.command) return sent;

  return { ...sent, tally: setMarksAside(sent.view, sent.tally) };
}

export function openReturn(
  view: ReturnView,
  warehouseId: string,
  { keepCounts }: { keepCounts: boolean }
): { sent: SentReturn; changed: boolean } {
  const before = sentReturns.get(view.id);
  const opened = before
    ? readAgain(keepCounts ? before : leaveReturn(before), view)
    : {
        sent: {
          view,
          tally: startTally(view),
          command: null,
          idempotencyKey: arrivalsInFlight.get(view.id) ?? crypto.randomUUID(),
          warehouseId,
        },
        changed: false,
      };
  sentReturns.set(view.id, opened.sent);

  return opened;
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
