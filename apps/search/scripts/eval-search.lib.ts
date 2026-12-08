// 검색 결과 전후 비교의 판정부. 조회·파일 입출력은 eval-search.ts 가 한다.

export type EvalRow = {
  q: string;
  total: number;
  keywordMatchCount: number | null;
  correctedQuery: string | null;
  resolution: string | null;
  /** 본 목록 상품 id (최대 500) 와 같은 순서의 이름 */
  mainIds: string[];
  mainNames: string[];
  similarIds: string[];
  similarNames: string[];
  tookMs: number;
};

export type EvalCase = {
  q: string;
  /** 본 목록 topN 안에 있어야 하는 상품 id */
  must?: string[];
  /** 본 목록의 어느 상품 이름에도 들어 있으면 안 되는 글자 */
  mustNotName?: string[];
  maxTotal?: number;
  /** 건수 하한. 상위 topN 밖에 오는 상품(카테고리로만 들어온 것)이 빠지지 않았는지 본다 */
  minTotal?: number;
  expectCorrected?: string;
  topN?: number;
};

const DEFAULT_TOP_N = 20;
const SLOWER_RATIO = 1.5;
const SLOWER_MIN_DIFF_MS = 100;

const compact = (value: string): string => value.replace(/\s+/g, '').toLowerCase();

export function checkCase(c: EvalCase, r: EvalRow): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const top = r.mainIds.slice(0, c.topN ?? DEFAULT_TOP_N);

  for (const id of c.must ?? []) {
    if (!top.includes(id)) reasons.push(`must ${id} 가 상위 ${c.topN ?? DEFAULT_TOP_N} 안에 없음`);
  }
  for (const banned of c.mustNotName ?? []) {
    const hit = r.mainNames.find((name) => compact(name).includes(compact(banned)));
    if (hit) reasons.push(`본 목록에 "${banned}" — ${hit}`);
  }
  if (c.maxTotal !== undefined && r.total > c.maxTotal) {
    reasons.push(`건수 ${r.total} > 상한 ${c.maxTotal}`);
  }
  if (c.minTotal !== undefined && r.total < c.minTotal) {
    reasons.push(`건수 ${r.total} < 하한 ${c.minTotal}`);
  }
  if (c.expectCorrected !== undefined && r.correctedQuery !== c.expectCorrected) {
    reasons.push(`고쳐 찾은 말 "${r.correctedQuery ?? ''}" ≠ "${c.expectCorrected}"`);
  }

  return { ok: reasons.length === 0, reasons };
}

export function compareSnapshots(
  before: EvalRow[],
  after: EvalRow[],
): {
  lostExact: { q: string; id: string; name: string }[];
  becameZero: string[];
  totals: { q: string; before: number; after: number }[];
  slower: { q: string; beforeMs: number; afterMs: number }[];
} {
  const afterByQ = new Map(after.map((r) => [r.q, r]));
  const lostExact: { q: string; id: string; name: string }[] = [];
  const becameZero: string[] = [];
  const totals: { q: string; before: number; after: number }[] = [];
  const slower: { q: string; beforeMs: number; afterMs: number }[] = [];

  for (const b of before) {
    const a = afterByQ.get(b.q);
    if (!a) continue;

    totals.push({ q: b.q, before: b.total, after: a.total });

    // 스냅샷은 앞쪽 몇 페이지만 담는다. 바꾼 뒤 목록을 끝까지 받았을 때만 「빠졌다」고 말할 수 있다.
    const fetchedAll = a.mainIds.length >= a.total;
    if (fetchedAll) {
      const needle = compact(b.q);
      const kept = new Set(a.mainIds);
      b.mainIds.forEach((id, index) => {
        const name = b.mainNames[index] ?? '';
        if (compact(name).includes(needle) && !kept.has(id)) {
          lostExact.push({ q: b.q, id, name });
        }
      });
    }

    if (b.total > 0 && a.total === 0 && !a.correctedQuery) {
      becameZero.push(b.q);
    }
    if (a.tookMs > b.tookMs * SLOWER_RATIO && a.tookMs - b.tookMs > SLOWER_MIN_DIFF_MS) {
      slower.push({ q: b.q, beforeMs: b.tookMs, afterMs: a.tookMs });
    }
  }

  return { lostExact, becameZero, totals, slower };
}
