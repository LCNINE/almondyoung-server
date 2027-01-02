import { permissionLabel } from '@/lib/auth/permission-labels';
import type {
  OutboundPreparationSummary,
  PreparationKind,
} from '@/lib/types/dto/fulfillment';
import { ALL_PRINT_BUCKETS } from './all-boxes-list';

const OTHER_TAB: Record<
  PreparationKind,
  { kind: PreparationKind; label: string }
> = {
  general: { kind: 'apart', label: '별도인쇄건' },
  apart: { kind: 'general', label: '일반건' },
};

// 검색어로 찾은 장수. 이 탭에 줄이 있는 분류만 센다
export function SearchResultLine({
  summary,
  keyword,
  kind,
}: {
  summary: OutboundPreparationSummary;
  keyword: string;
  kind: PreparationKind;
}) {
  const found = summary.buckets
    .filter(
      (entry) =>
        kind === 'general' ||
        ALL_PRINT_BUCKETS.some((bucket) => bucket === entry.bucket)
    )
    .reduce((total, entry) => total + entry.count, 0);
  const other = OTHER_TAB[kind];
  const otherCount = summary.kindCounts?.[other.kind] ?? 0;

  return (
    <div
      role="status"
      aria-label="검색 결과"
      className="space-y-1 border border-[#c9ced6] bg-[#f5f6f8] px-3 py-2"
    >
      <p className="font-semibold">
        {found > 0
          ? `«${keyword}»(으)로 찾은 상자 ${found}장 — 내역보기에서 보낼 상자를 골라 주세요.`
          : `«${keyword}»(으)로 찾은 상자가 없어요. 이 창고에서 송장을 기다리는 상자만 찾아요.`}
        {otherCount > 0 && ` ${other.label} 탭에 ${otherCount}장 있어요.`}
      </p>
      {summary.keywordScope === 'order_no' && (
        <p>
          주문번호로만 찾았어요. 받는 분 이름으로 찾으려면{' '}
          {permissionLabel('fulfillment.recipient.read')} 권한이 필요해요.
        </p>
      )}
    </div>
  );
}
