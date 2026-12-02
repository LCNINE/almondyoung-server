const DEFAULT_LABEL = '주문을 가져오지 못했습니다. 개발팀에 확인을 요청해 주세요.';

/** 수집 오류 원문에는 채널 응답이나 쿼리 값이 섞일 수 있다. 화면에는 원문 대신 정해진 문구만 준다. */
export function syncErrorLabel(message: string | null): string | null {
  if (!message) {
    return null;
  }

  const status = Number(/(?:status code|쿠팡|HTTP)\s*(\d{3})\b/i.exec(message)?.[1] ?? 0);

  if (status === 401 || status === 403 || /unauthorized|forbidden|인증/i.test(message)) {
    return '주문 조회 인증에 실패했습니다. 연동 키를 확인해 주세요.';
  }

  if (status === 429 || /too many requests/i.test(message)) {
    return '채널이 요청을 잠시 제한했습니다. 잠시 뒤 다시 시도해 주세요.';
  }

  if (status >= 500) {
    return '채널 서버에 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.';
  }

  if (/timeout|시간 초과|네트워크|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed/i.test(message)) {
    return '채널에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
  }

  return DEFAULT_LABEL;
}
