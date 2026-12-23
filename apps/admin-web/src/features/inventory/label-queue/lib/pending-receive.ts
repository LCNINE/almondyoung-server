import {
  createPendingRequest,
  type Pending,
} from '@/features/inventory/status/utils/pending-request';
import type {
  LabelQueueLine,
  LabelQueueReceiveRequest,
} from '@/lib/api/domains/inventory/label-queue.client';
import { receiveRefused, rejectedForSure } from '../hooks/use-label-queue';

/** 보낼 입고 한 번. 결과를 모르면 이 본문 그대로 다시 보낸다. */
export interface Receipt {
  body: LabelQueueReceiveRequest;
  lines: LabelQueueLine[];
}

const count = (n: number) => n.toLocaleString('ko-KR');

export function pendingReceiveText(
  { request: { lines }, unsure }: Pending<Receipt>,
  warehouseName: string
): string {
  const [first, ...rest] = lines;
  const what = `${first.productName} ${first.optionName} ${count(first.copies)}장${rest.length ? ` 외 ${count(rest.length)}건` : ''}`;

  return unsure
    ? `${warehouseName}에 ${what}을 입고했는지 아직 확인하지 못했어요`
    : `${warehouseName}에 ${what} 입고를 보내고 있어요`;
}

const createStore = () =>
  createPendingRequest<Receipt>({
    windowName: '인쇄대기',
    textOf: (pending) => pendingReceiveText(pending, '고른 창고'),
    isUnsure: (err, wasUnsure) =>
      wasUnsure ? !receiveRefused(err) : !rejectedForSure(err),
  });

const stores = new Map<string, ReturnType<typeof createStore>>();

/** 남은 입고는 보낸 사람에게만 이어진다. */
export function pendingReceiveOf(userId: string) {
  const store = stores.get(userId) ?? createStore();

  stores.set(userId, store);

  return store;
}
