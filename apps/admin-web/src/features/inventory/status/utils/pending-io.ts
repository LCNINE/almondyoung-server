import { useSyncExternalStore } from 'react';
import type {
  AdjustStockDto,
  SimpleInboundDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { numberText } from './stock-row';
import { maybeApplied, ResultUnknownError, StockError } from './stock-write';

export type IoLine = { skuId: string; name: string; quantity: number };

export type IoRequest = {
  key: string;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  lines: IoLine[];
} & (
  | { mode: 'in'; body: SimpleInboundDto }
  | { mode: 'out'; body: AdjustStockDto }
);

export type PendingIo = {
  request: IoRequest;
  sending: boolean;
  unsure: boolean;
};

let pending: PendingIo | null = null;
const listeners = new Set<() => void>();

const askBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();

function setPending(next: PendingIo | null) {
  pending = next;

  if (next) {
    window.addEventListener('beforeunload', askBeforeLeaving);
  } else {
    window.removeEventListener('beforeunload', askBeforeLeaving);
  }

  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export const getPendingIo = () => pending;

export const usePendingIo = () =>
  useSyncExternalStore(subscribe, getPendingIo, () => null);

export const ioName = (mode: IoRequest['mode']) =>
  mode === 'in' ? '입고' : '출고';

export const lineText = (lines: IoLine[]) =>
  lines.map((line) => `${line.name} ${numberText(line.quantity)}개`).join(', ');

export const shortLineText = (lines: IoLine[]) =>
  lines.length > 3
    ? `${lineText(lines.slice(0, 1))} 외 옵션 ${lines.length - 1}개`
    : lineText(lines);

export function pendingIoText({ request, unsure }: PendingIo): string {
  const what = `${request.warehouse.name} ${ioName(request.mode)}(${shortLineText(request.lines)})`;

  return unsure
    ? `${what}의 결과를 확인하지 못했어요`
    : `${what}를 보내고 있어요`;
}

export async function sendIo(
  request: IoRequest,
  post: (request: IoRequest) => Promise<unknown>
) {
  if (pending && (pending.sending || pending.request !== request)) {
    throw new StockError(pendingIoText(pending));
  }

  const unsure = pending?.unsure ?? false;

  setPending({ request, sending: true, unsure });

  try {
    await post(request);
  } catch (err) {
    if (maybeApplied(err, unsure)) {
      setPending({ request, sending: false, unsure: true });

      throw new ResultUnknownError();
    }

    setPending(null);

    throw err;
  }

  setPending(null);
}
