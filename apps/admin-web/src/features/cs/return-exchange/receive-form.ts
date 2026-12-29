import type {
  CustomerReturnStatus,
  CustomerReturnView,
  CustomerReturnViewItem,
  RecordCustomerReturnArrivalBody,
  RecordCustomerReturnInspectionBody,
} from '@/lib/types/dto/customer-returns';

export type ReceiveEntry = { received: number; rejected: number; held: number };
export type ReceiveForm = Record<string, ReceiveEntry>;
export type ReceiveOutcome =
  | 'none'
  | 'short'
  | 'held'
  | 'exchange'
  | 'exchange_released'
  | 'refund';

const EMPTY: ReceiveEntry = { received: 0, rejected: 0, held: 0 };

const clamp = (value: number, max: number) =>
  Math.min(Math.max(0, Math.trunc(value) || 0), Math.max(0, max));

export const canReceive = (status: CustomerReturnStatus) =>
  status === 'expected' || status === 'arrived';

export const returnItems = (view: CustomerReturnView) =>
  view.lines.flatMap((line) => line.items);

export const isMissingClosed = (view: CustomerReturnView) =>
  view.csResolution?.missing !== undefined;

export function remainingQty(
  view: CustomerReturnView,
  item: CustomerReturnViewItem
): number {
  if (isMissingClosed(view)) return 0;

  return Math.max(0, item.expectedQty - item.arrivedQty);
}

export const entryOf = (form: ReceiveForm, itemId: string) =>
  form[itemId] ?? EMPTY;

export function shortQty(view: CustomerReturnView, form: ReceiveForm): number {
  return returnItems(view).reduce(
    (sum, item) =>
      sum + remainingQty(view, item) - entryOf(form, item.id).received,
    0
  );
}

export function startReceiveForm(view: CustomerReturnView): ReceiveForm {
  return Object.fromEntries(
    returnItems(view).map((item) => [
      item.id,
      { ...EMPTY, received: remainingQty(view, item) },
    ])
  );
}

export function editReceiveEntry(
  view: CustomerReturnView,
  form: ReceiveForm,
  itemId: string,
  change: Partial<ReceiveEntry>
): ReceiveForm {
  const item = returnItems(view).find((entry) => entry.id === itemId);

  if (!item) return form;

  const current = entryOf(form, itemId);
  const wanted = { ...current, ...change };
  const received = clamp(wanted.received, remainingQty(view, item));
  const arrived = item.arrivedQty + received;
  const onlyHeld = change.held !== undefined && change.rejected === undefined;
  const held = clamp(wanted.held, arrived - (onlyHeld ? current.rejected : 0));
  const rejected = clamp(wanted.rejected, arrived - held);
  const next = { ...form, [itemId]: { received, rejected, held } };

  if (shortQty(view, next) === 0) return next;

  return Object.fromEntries(
    Object.entries(next).map(([id, entry]) => [
      id,
      { ...EMPTY, received: entry.received },
    ])
  );
}

export function receiveOutcome(
  view: CustomerReturnView,
  form: ReceiveForm
): ReceiveOutcome {
  if (shortQty(view, form) > 0) {
    return arrivalItems(view, form).length > 0 ? 'short' : 'none';
  }

  if (Object.values(form).some((entry) => entry.held > 0)) return 'held';

  if (view.kind !== 'exchange') return 'refund';

  return view.exchangeReleasedAt ? 'exchange_released' : 'exchange';
}

export function arrivalItems(
  view: CustomerReturnView,
  form: ReceiveForm
): RecordCustomerReturnArrivalBody['items'] {
  return returnItems(view)
    .map((item) => ({
      customerReturnItemId: item.id,
      quantity: entryOf(form, item.id).received,
      knownArrivedQty: item.arrivedQty,
    }))
    .filter(({ quantity }) => quantity > 0);
}

export function inspectionItems(
  view: CustomerReturnView,
  form: ReceiveForm
): RecordCustomerReturnInspectionBody['items'] {
  return returnItems(view).map((item) => {
    const { received, rejected, held } = entryOf(form, item.id);

    return {
      customerReturnItemId: item.id,
      accepted: item.arrivedQty + received - rejected - held,
      rejected,
      held,
    };
  });
}
