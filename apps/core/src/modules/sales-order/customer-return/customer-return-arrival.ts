import { BadRequestError, ConflictError } from '@app/shared';

export type CustomerReturnArrivalItemInput = {
  customerReturnItemId: string;
  quantity: number;
  /** 화면이 보고 있던 도착 수량. 없으면 견주지 않는다(옛 물류앱) */
  knownArrivedQty?: number;
};

type RecordedArrival = { idempotencyKey: string; customerReturnItemId: string; quantity: number };

export const arrivalKey = (idempotencyKey: string, itemId: string) => `${idempotencyKey}:${itemId}`;

/** 이미 받은 키(재시도)는 같은 항목·수량인지만 보고 빼고, 처음 보는 키의 항목만 돌려준다(N4). */
export function unrecordedArrivals(
  idempotencyKey: string,
  items: CustomerReturnArrivalItemInput[],
  recorded: RecordedArrival[],
): CustomerReturnArrivalItemInput[] {
  const recordedByKey = new Map(recorded.map((row) => [row.idempotencyKey, row]));

  return items.filter((item) => {
    const prior = recordedByKey.get(arrivalKey(idempotencyKey, item.customerReturnItemId));

    if (prior && (prior.customerReturnItemId !== item.customerReturnItemId || prior.quantity !== item.quantity)) {
      throw new ConflictError(
        `idempotencyKey ${idempotencyKey} already recorded a different arrival for item ${item.customerReturnItemId}`,
      );
    }

    return !prior;
  });
}

export function assertReceivable(
  item: CustomerReturnArrivalItemInput,
  state: { expectedQty: number; arrivedQty: number; missingClosed: boolean },
): void {
  // 미도착으로 닫은 반품은 새 소포를 받지 않는다(N8)
  if (state.missingClosed) {
    throw new ConflictError('미도착으로 닫은 반품입니다');
  }

  if (item.knownArrivedQty !== undefined && item.knownArrivedQty !== state.arrivedQty) {
    throw new ConflictError('그사이 도착 수량이 바뀌었습니다. 다시 확인해 주세요.');
  }

  const sum = state.arrivedQty + item.quantity;

  if (sum > state.expectedQty) {
    throw new BadRequestError(
      `Arrival exceeds expected quantity for item ${item.customerReturnItemId}: ${sum} > ${state.expectedQty}`,
    );
  }
}
