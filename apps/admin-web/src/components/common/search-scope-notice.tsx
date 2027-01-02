import type { OrderKeywordScope } from '@/lib/types/dto/orders';

/** 권한에 따라 줄어든 통합검색 범위를 결과 곁에서 알린다. */
export function SearchScopeNotice({
  active,
  keyword,
  scope,
}: {
  active: boolean;
  keyword?: string;
  scope?: OrderKeywordScope;
}) {
  if (!active || !keyword?.trim() || scope !== 'order-product') return null;

  return (
    <span role="status" className="text-xs text-gray-700">
      이 계정의 통합검색은 주문번호·상품명만 찾습니다.
    </span>
  );
}
