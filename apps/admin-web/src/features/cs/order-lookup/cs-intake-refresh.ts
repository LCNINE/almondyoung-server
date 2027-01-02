import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { linkedCsCaseIds } from './linked-cs-cases';

/** 연결 목록을 실제로 읽은 경우에만 다음 접수 선택을 허용한다. */
export async function refreshCsIntakeOrder(
  refetch: (options: {
    throwOnError: true;
  }) => Promise<{
    data?: { businessTimeline?: SalesOrderBusinessTimelineItemDto[] };
  }>,
  orderId: string
): Promise<string[]> {
  const result = await refetch({ throwOnError: true });

  if (!Array.isArray(result.data?.businessTimeline)) {
    throw new Error('연결된 CS 건 정보를 확인할 수 없습니다.');
  }

  return linkedCsCaseIds(orderId, result.data.businessTimeline);
}
