import type {
  AdjustStockDto,
  SimpleInboundDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { createPendingRequest, type Pending } from './pending-request';
import { numberText } from './stock-row';

export type IoLine = { skuId: string; name: string; quantity: number };

export type IoRequest = {
  key: string;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  lines: IoLine[];
} & (
  | { mode: 'in'; body: SimpleInboundDto; toQueue?: boolean }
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
    : lineText(lines);

export function pendingIoText({ request, unsure }: PendingIo): string {
  const what = `${request.warehouse.name} ${ioName(request.mode)}(${shortLineText(request.lines)})`;

  return unsure
    ? `${what}의 결과를 확인하지 못했어요`
    : `${what}를 보내고 있어요`;
}

export const {
  get: getPendingIo,
  usePending: usePendingIo,
  send: sendIo,
} = createPendingRequest<IoRequest>({
  windowName: '입고·출고',
  textOf: pendingIoText,
});
