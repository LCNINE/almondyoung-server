import { qwertyToHangul } from '../utils/text.utils';

/**
 * 확실한 결과가 없거나 몇 건뿐일 때 「고쳐서 찾기」를 시도하는 순서.
 *
 * 순서가 한 곳에 있어야 한다 — 검색어마다 절을 하나씩 덧붙이다 보면 어느 것이 먼저 먹는지
 * 아무도 모르게 된다. 호출부는 이 목록을 앞에서부터 돌며 처음 결과가 나온 제안을 쓴다.
 */

export type RescueName = 'qwerty' | 'spell';

export interface QueryRescuer {
  readonly name: RescueName;
  /**
   * true 면 「찾을 줄 아는 말」이다 — 찾은 건수를 0건 통계에 그대로 남긴다.
   * false 면 추측이다 — 틀릴 수 있으므로 통계에는 0건으로 남기고 고쳐 찾은 말을 따로 적는다.
   */
  readonly countsAsFound: boolean;
  propose(q: string): string[];
}

interface SpellSuggester {
  suggest(query: string): string | null;
}

// 자판만 한글로 안 바꾸고 친 것("xpdlvm" → 테이프). 뜻이 하나로 정해진다.
const qwertyRescuer: QueryRescuer = {
  name: 'qwerty',
  countsAsFound: true,
  propose(q: string): string[] {
    const hangul = qwertyToHangul(q.trim());
    return hangul ? [hangul] : [];
  },
};

// 상품명에 있는 말 중 닮은 것으로 고친다. 검색어 전체를 먼저 보고, 다음에 낱말마다 본다 —
// "노몬드 굴루" 는 "노몬드" 가 멀쩡해서 전체로는 닮은 말이 없다.
function spellRescuer(spell: SpellSuggester): QueryRescuer {
  return {
    name: 'spell',
    countsAsFound: false,
    propose(q: string): string[] {
      const trimmed = q.trim();
      if (!trimmed) {
        return [];
      }

      const words = trimmed.split(/\s+/);
      const wordwise = words.map((word) => spell.suggest(word) ?? word).join(' ');
      const candidates = [spell.suggest(trimmed), words.length > 1 ? wordwise : null];

      return [...new Set(candidates.filter((c): c is string => Boolean(c) && c !== trimmed))];
    },
  };
}

export function buildRescueOrder(spell: SpellSuggester): QueryRescuer[] {
  return [
    qwertyRescuer,
    spellRescuer(spell),
    // 묘사형 검색("눈썹 붙이는거")의 해석이 들어올 자리. 항목 하나를 여기에 더한다.
  ];
}
