import { errorMessage } from '../../core/data/errorMessage';
import { ApiError } from '../../core/data/httpClient';

export function adjustRejection(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'BATCH_CONTROLLED_STOCK')
      return '출고 작업에 잡힌 수라 더 줄일 수 없어요';

    if (error.code === 'INBOUND_ORIGIN_STOCK_PROTECTED')
      return '아직 적치하지 않은 입고 수라 줄일 수 없어요';

    if (
      `${error.serverMessage ?? ''} ${error.message}`.includes(
        '주문이 잡아 둔 재고'
      )
    )
      return '작업 중인 주문이 잡아 둔 수라 줄일 수 없어요 · 실사로 맞춰 주세요';
  }

  return errorMessage(error, 'adjust');
}
