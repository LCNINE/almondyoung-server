import type {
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
  shortQty,
  startReceiveForm,
  type ReceiveEntry,
  type ReceiveForm,
} from '../../receive-form';

export type Warehouse = { id: string; name: string };

export type Command = {
  warehouse: Warehouse | null;
  arrival: RecordCustomerReturnArrivalBody | null;
  inspection: RecordCustomerReturnInspectionBody | null;
};

export type ReceiveBox = {
  phase: 'loading' | 'failed' | 'ready';
  view: CustomerReturnView | null;
  form: ReceiveForm;
  remembered: ReceiveForm | null;
  idempotencyKey: string;
  error: string | null;
  command: Command | null;
};

export type ReadyBox = ReceiveBox & { view: CustomerReturnView };

export const UNKNOWN_RESULT = '결과를 확인하지 못했어요. 다시 눌러 주세요';
export const NOT_RECEIVED = '입고처리하지 못했어요. 다시 확인해 주세요';
const RECEIPT_CHANGED =
  '그사이 도착 수량이 바뀌었어요. 확인하고 다시 적어 주세요';

export const newBox = (): ReceiveBox => ({
  phase: 'loading',
  view: null,
  form: {},
  remembered: null,
  idempotencyKey: crypto.randomUUID(),
  error: null,
  command: null,
});

export const reopenBox = (box: ReceiveBox): ReceiveBox => ({
  ...box,
  phase: 'loading',
  error: null,
});

export function isReceivable(box: ReceiveBox): box is ReadyBox {
  return (
    box.phase === 'ready' && box.view !== null && canReceive(box.view.status)
  );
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

function sameReceipt(box: ReceiveBox, view: CustomerReturnView): boolean {
  return box.view !== null && receiptOf(box.view) === receiptOf(view);
}

function recall(box: ReadyBox): ReadyBox {
  if (!box.remembered || shortQty(box.view, box.form) > 0) return box;

  const form = Object.entries(box.remembered).reduce(
    (filled, [id, { rejected, held }]) =>
      editReceiveEntry(box.view, filled, id, { rejected, held }),
    box.form
  );

  return { ...box, form, remembered: null };
}

export function readAgain(
  box: ReceiveBox,
  view: CustomerReturnView
): ReceiveBox {
  const next: ReadyBox = { ...box, phase: 'ready', view };

  if (!canReceive(view.status)) {
    return {
      ...next,
      command: null,
      error: box.error === NOT_RECEIVED ? null : box.error,
    };
  }

  if (!box.view) return recall({ ...next, form: startReceiveForm(view) });

  if (sameReceipt(box, view)) {
    return { ...next, error: box.command ? UNKNOWN_RESULT : box.error };
  }

  return recall({
    ...next,
    form: {},
    remembered: box.remembered ?? box.form,
    idempotencyKey: crypto.randomUUID(),
    command: null,
    error: RECEIPT_CHANGED,
  });
}

const hasMarks = (form: ReceiveForm) =>
  Object.values(form).some(({ rejected, held }) => rejected > 0 || held > 0);

/** 덜 온 채 기록한 반품 — 적어 둔 불량·보류만 남기고 수량은 다음에 새로 읽어 채운다 */
export function boxAfterShort(box: ReceiveBox): ReceiveBox | null {
  return box.remembered && hasMarks(box.remembered)
    ? { ...newBox(), remembered: box.remembered }
    : null;
}

/** 도착만 적힌 반품 — 다시 보낼 것은 검수뿐이다 */
export function boxAfterArrival(
  box: ReadyBox,
  view: CustomerReturnView,
  command: Command
): ReadyBox {
  const form = Object.fromEntries(
    Object.entries(box.form).map(([id, entry]) => [
      id,
      { ...entry, received: 0 },
    ])
  );

  return {
    ...box,
    view,
    form,
    command: { ...command, arrival: null },
    error: null,
  };
}

export function editBox(
  box: ReceiveBox,
  itemId: string,
  change: Partial<ReceiveEntry>
): ReceiveBox {
  if (!box.view) return box;

  const form = editReceiveEntry(box.view, box.form, itemId, change);

  return recall({
    ...box,
    view: box.view,
    form,
    remembered:
      box.remembered ?? (shortQty(box.view, form) > 0 ? box.form : null),
  });
}

export function toCommand(box: ReadyBox, warehouse: Warehouse | null): Command {
  const items = arrivalItems(box.view, box.form);
  const inspection =
    receiveOutcome(box.view, box.form) === 'short'
      ? null
      : { items: inspectionItems(box.view, box.form) };

  return {
    warehouse,
    arrival:
      items.length > 0
        ? {
            warehouseId: warehouse?.id ?? '',
            items,
            idempotencyKey: box.idempotencyKey,
            ...(inspection && { inspection: inspection.items }),
          }
        : null,
    inspection,
  };
}
