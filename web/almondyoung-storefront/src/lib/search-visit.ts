// 검색 통계용 익명 방문 값. 무작위 UUID 이며 로그인 상태·계정·기기와 잇지 않는다.
// 의존성 없는 순수 모듈 — 미들웨어(edge)와 서버 양쪽에서 import 한다.

export const SEARCH_VISIT_COOKIE = "_ay_sv"
export const SEARCH_VISIT_HEADER = "x-search-visit"
// 30분 움직임이 없으면 새 값이 된다 (요청마다 쿠키를 다시 굴려 만료를 미룬다).
export const SEARCH_VISIT_MAX_AGE = 60 * 30

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function resolveSearchVisit(
  existing: string | undefined,
  create: () => string
): string {
  if (existing && UUID_RE.test(existing)) return existing.toLowerCase()
  return create()
}

const CRAWLER_UA = /bot|crawl|spider|slurp|bingpreview/i

export function isCrawlerUserAgent(
  userAgent: string | null | undefined
): boolean {
  return CRAWLER_UA.test(userAgent ?? "")
}

// 쿠키는 페이지를 받는 GET 에서만 굴린다. 서버 액션(POST) 응답에 쿠키를 실으면 Next 가
// «쿠키가 바뀌었다» 고 보고 그 페이지를 통째로 다시 그린다 — 카드마다 액션이 있는 화면은
// 한 번 열 때 수십 번 다시 그려진다(2026-12-09 라이브 실측: 검색 한 번에 기록 60건).
export function shouldRollSearchVisit(
  method: string,
  nextActionHeader: string | null | undefined
): boolean {
  return method.toUpperCase() === "GET" && !nextActionHeader
}
