const KOREAN_MOBILE = /^01[016789]\d{7,8}$/

/** 숫자만 남기고 국가번호(82)를 0 으로 바꾼다. 서버(ugc-service)의 정규화와 같은 규칙이다. */
export function toLocalMobile(input: string | null | undefined): string {
  const digits = (input ?? "").replace(/\D/g, "")
  return digits.startsWith("82") ? `0${digits.slice(2)}` : digits
}

export function isKoreanMobile(input: string): boolean {
  return KOREAN_MOBILE.test(toLocalMobile(input))
}
