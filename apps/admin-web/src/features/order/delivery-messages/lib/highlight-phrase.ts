const MIN_LENGTH = 2;
const MAX_LENGTH = 30;

export function normalizePhrase(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function phraseError(phrase: string): string | null {
  const length = [...phrase].length;

  if (length < MIN_LENGTH || length > MAX_LENGTH) {
    return `문구는 ${MIN_LENGTH}자 이상 ${MAX_LENGTH}자 이하여야 합니다.`;
  }

  return /[\p{Nd}#*＃＊]/u.test(phrase)
    ? '문구에는 숫자, #, * 를 넣을 수 없습니다.'
    : null;
}
