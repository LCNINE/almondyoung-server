import type { ConsolidationProgressResponse } from '@/lib/types/dto/fulfillment';

// 합포장 진행 중에는 이 화면의 직접 무효보다 진행 안내에서 처리한다.
export function waybillVoidLockReason(
  consolidation: {
    data: ConsolidationProgressResponse | null | undefined;
    isSuccess: boolean;
    isError: boolean;
  },
  shipmentId: string
): string | null {
  if (consolidation.isError) {
    return '묶음 진행 상태를 확인하지 못했어요. 새로고침해 주세요';
  }

  if (!consolidation.isSuccess) {
    return '묶음 진행 상태를 확인하는 중이에요';
  }

  const isPendingSource =
    consolidation.data?.status === 'pending' &&
    consolidation.data.sources.some(
      (source) => source.shipmentId === shipmentId
    );

  return isPendingSource
    ? '묶음 진행 중에는 위 진행 안내에서 운송장을 취소해요'
    : null;
}
