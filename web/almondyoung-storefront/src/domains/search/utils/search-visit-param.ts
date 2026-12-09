/**
 * 검색 앱에 넘길 방문 값을 고른다. 크롤러에게는 방문 값도 보내지 않는다.
 * 값의 형식 검사는 검색 앱이 한다(UUID 가 아니면 무시).
 */
export function visitIdForSearch(input: {
  isCrawler: boolean
  headerValue: string | null
}): string | undefined {
  if (input.isCrawler) return undefined
  return input.headerValue || undefined
}
