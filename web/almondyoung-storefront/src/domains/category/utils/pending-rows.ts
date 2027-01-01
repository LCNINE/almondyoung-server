/**
 * 미리 잡아 둘 상품 수의 상한. 다음 묶음 하나(12개)만 잡으면 응답이 0.6초일 때
 * 빠르게 내린 고객이 그 자리를 지나쳐 버린다. 남은 상품을 전부 잡으면 바닥으로
 * 한 번에 간 고객 화면을 채우느라 수십 번을 연달아 부른다.
 */
const MAX_PENDING_ITEMS = 60

/**
 * 아직 안 온 상품이 차지할 줄 수. 상품이 오기 전에 이만큼 자리를 잡아 두면,
 * 빠르게 내린 고객 화면에 푸터가 나왔다가 상품이 붙으며 밀려나는 일이 없다.
 *
 * 화면에 있는 개수가 아니라 페이지 번호로 남은 상품을 센다. 비회원에게 가린
 * 상품이나 `?page=N` 으로 건너뛴 앞 페이지 때문에 화면 개수는 전체와 어긋난다.
 */
export function countPendingRows({
  itemCount,
  columns,
  nextPage,
  totalCount,
  limit,
}: {
  itemCount: number
  columns: number
  nextPage: number | null
  totalCount: number
  limit: number
}): number {
  if (nextPage === null) return 0

  const pendingItemCount = Math.min(
    MAX_PENDING_ITEMS,
    totalCount - (nextPage - 1) * limit
  )
  const addedRows =
    Math.ceil((itemCount + pendingItemCount) / columns) -
    Math.ceil(itemCount / columns)

  // 불러오는 중·다시 시도 표시가 들어갈 한 줄은 늘 남긴다
  return Math.max(1, addedRows)
}
