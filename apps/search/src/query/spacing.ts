/**
 * 붙여 쓴 검색어를 띄어 쓴 검색어로 바꾼다 ("노몬드글루" → "노몬드 글루").
 *
 * 형태소 분석기에 맡기지 않는다 — 이 업계의 낱말을 모른다("캐릭터브러쉬" → 캐릭/터브/러쉬).
 * 어디서 띄울지는 상품명에 실제로 있는 낱말이 정한다(segment).
 *
 * @returns 가를 낱말이 하나도 없으면 null
 */
export function spacingVariant(q: string, segment: (word: string) => string[] | null): string | null {
  const words = q.trim().split(/\s+/).filter(Boolean);
  let changed = false;

  const spaced = words.map((word) => {
    const pieces = segment(word);
    if (!pieces) {
      return word;
    }
    changed = true;
    return pieces.join(' ');
  });

  return changed ? spaced.join(' ') : null;
}
