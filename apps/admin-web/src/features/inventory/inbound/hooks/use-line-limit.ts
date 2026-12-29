import { useInboundLineState } from '@/lib/services/inventory';
import type { LineLimit } from '../lib/receipt-line-cancel';

/** 취소와 회송 창의 한도. lineId 를 넘기는 동안만 읽고, 열 때마다 새로 읽는다 */
export function useLineLimit(
  lineId: string | null,
  warehouseId: string,
  onShelf: boolean
) {
  const { data, error, fetchStatus, isError, refetch } = useInboundLineState(
    lineId,
    warehouseId
  );
  const state = lineId && data ? data : null;
  const limitOf = (max: number): LineLimit => ({
    max,
    onShelf,
    heldBy: state?.cancelReservations?.heldBy ?? [],
  });

  return {
    state,
    cancelLimit: state && limitOf(state.cancelableQty),
    returnLimit: state && limitOf(state.returnableQty),
    reading: {
      limitError: error,
      onRetryLimit: () => void refetch(),
      refreshing: fetchStatus !== 'idle' || isError,
    },
  };
}
