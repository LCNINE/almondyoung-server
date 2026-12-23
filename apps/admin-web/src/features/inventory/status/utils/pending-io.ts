import type {
  AdjustStockDto,
  ShelfDto,
  SimpleInboundDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { pendingIoStorage } from './pending-io-storage';
import { createPendingRequest, type Pending } from './pending-request';
import { numberText } from './stock-row';

export type IoLine = {
  skuId: string;
  name: string;
  quantity: number;
  shelf?: ShelfDto;
  remember?: boolean;
};

export type IoRequest = {
  key: string;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  lines: IoLine[];
} & (
  | {
      mode: 'in';
      body: SimpleInboundDto;
      toQueue?: boolean;
      scanned?: boolean;
    }
  | { mode: 'out'; body: AdjustStockDto }
);

export type PendingIo = Pending<IoRequest>;

export const ioName = (mode: IoRequest['mode']) =>
  mode === 'in' ? '입고' : '출고';

export const lineText = (lines: IoLine[]) =>
  lines.map((line) => `${line.name} ${numberText(line.quantity)}개`).join(', ');

export const shortLineText = (lines: IoLine[]) =>
  lines.length > 3
    ? `${lineText(lines.slice(0, 1))} 외 옵션 ${lines.length - 1}개`
    : lines
        .map((line) =>
          line.shelf
            ? `${lineText([line])} → ${line.shelf.code}`
            : lineText([line])
        )
        .join(', ');

/** 선반 없이 입고존에 남은 것이 있으면 어디서 넣는지 알린다. */
export function leftText(lines: IoLine[]): string {
  const left = lines.filter((line) => !line.shelf).length;

  if (left === 0) return '';

  return lines.length === 1
    ? ' · 선반은 물류앱 적치에서 넣어요'
    : ` · ${numberText(left)}건은 물류앱 적치에서 넣어요`;
}

export function receivedText(lines: IoLine[]): string {
  if (lines.length > 1) {
    return `${lines[0].name} 외 ${numberText(lines.length - 1)}건 입고${leftText(lines)}`;
  }

  return lines[0].shelf
    ? shortLineText(lines)
    : `${lineText(lines)} 입고${leftText(lines)}`;
}

export function scannedText([line]: IoLine[]): string {
  return line.shelf
    ? shortLineText([line])
    : `${lineText([line])} 입고 · 정해진 선반이 없어 적치에 남겼어요`;
}

export function pendingIoText({ request, unsure }: PendingIo): string {
  const what = `${request.warehouse.name} ${ioName(request.mode)}(${shortLineText(request.lines)})`;

  return unsure
    ? `${what}의 결과를 확인하지 못했어요`
    : `${what}를 보내고 있어요`;
}

const createStore = (userId: string) =>
  createPendingRequest<IoRequest>({
    windowName: '입고·출고',
    textOf: pendingIoText,
    storage: userId ? pendingIoStorage(userId) : undefined,
  });

const stores = new Map<string, ReturnType<typeof createStore>>();

/** 남은 입고·출고는 보낸 사람에게만 이어진다. */
export function pendingIoOf(userId: string) {
  const store = stores.get(userId) ?? createStore(userId);

  stores.set(userId, store);

  return store;
}
