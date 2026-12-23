const DASHED = /^([A-Z]{1,2})-?(\d{1,2})-(\d{1,3})$/;
const COMPACT = /^([A-Z]{1,2})-?(\d{2})(\d{2,3})$/;

export const shelfText = (text: string) => text.trim().toUpperCase();

/** 끝까지 적은 선반 번호를 `Z-02-11` 꼴로 읽는다. 서버가 새로 만들지 않는 번호는 null. */
export function parseShelfCode(text: string): string | null {
  const typed = shelfText(text);
  const m = DASHED.exec(typed) ?? COMPACT.exec(typed);

  if (!m) return null;

  const [, column, rack, bin] = m;

  if (!Number(rack) || !Number(bin)) return null;
  if (bin.length === 3 && bin.startsWith('0')) return null;

  return `${column}-${rack.padStart(2, '0')}-${bin.padStart(2, '0')}`;
}

/** 적는 중인 글자를 등록된 번호의 하이픈 자리에 맞춘 검색어. */
export function shelfSearchTerm(text: string): string {
  const typed = shelfText(text);

  return (
    parseShelfCode(typed) ??
    typed
      .replace(
        /^([A-Z]{1,2})-?(\d{1,2})-(\d{0,3})$/,
        (_, column: string, rack: string, bin: string) =>
          `${column}-${rack.padStart(2, '0')}-${bin}`
      )
      .replace(/^([A-Z]{1,2})(\d{1,2})$/, '$1-$2')
      .replace(/^([A-Z]{1,2})-?(\d{2})(\d)$/, '$1-$2-$3')
      .replace(/^(\d{2})(\d{1,3})$/, '$1-$2')
  );
}

const CLOSED_DIGITS = '013678';

/** 받침에 맞는 조사를 붙인다. 읽는 소리를 모르는 글자로 끝나면 받침이 있는 쪽을 쓴다. */
export function withParticle(word: string, closed: string, open: string) {
  const last = word.at(-1) ?? '';
  const hangul = last.charCodeAt(0) - 0xac00;
  const isOpen = /\d/.test(last)
    ? !CLOSED_DIGITS.includes(last)
    : hangul >= 0 && hangul < 11172 && hangul % 28 === 0;

  return `${word}${isOpen ? open : closed}`;
}
