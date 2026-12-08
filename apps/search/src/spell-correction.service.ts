import { Injectable, Logger } from '@nestjs/common';
import { OpenSearchService } from './opensearch.service';
import { toJamo, toRoman } from './utils/text.utils';

// 자모 기준 편집 거리 상한. "나찌반"↔"니치반"이 2(ㅏ↔ㅣ, ㅉ↔ㅊ)라 2까지 본다.
// 3 을 넘기면 "글루"↔"클립" 같은 무관한 쌍이 붙는다.
const MAX_DISTANCE = 2;
// 짧은 검색어는 편집 거리 2 가 곧 절반이라 다른 단어가 된다. 음절 수로 상한을 조인다.
const MAX_DISTANCE_BY_SYLLABLE: Record<number, number> = { 1: 0, 2: 1, 3: 2 };
// 상품명에서 뽑은 후보 중 이 길이 미만은 버린다 — "1개", "대" 같은 조각이 교정 대상이 되면 안 된다.
// 로마자 기준 상한. "탯밤"→taetbam 을 고객은 tatbam 으로 친다(거리 1). 2 를 주면
// 정답이 없는 검색어가 엉뚱한 말로 끌려간다 — tatbam 이 "풋밤"(putbam, 거리 2)이 됐다.
// 짧은 검색어는 거리 1 도 다른 말이 되므로 길이로 더 조인다 — 4 글자에 1 을 주면
// 브랜드 "bare" 가 "카레"(kare)가 된다. 5 글자부터 열어야 "perma"→"퍼마"(peoma)가 산다.
const MAX_ROMAN_DISTANCE = 1;
const MAX_ROMAN_DISTANCE_BY_LENGTH: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 };
const MIN_CANDIDATE_LENGTH = 2;
const MAX_CANDIDATE_LENGTH = 12;
// 사전 구축 시 훑을 상품 수 상한. 부팅이 색인 크기에 끌려가지 않게 막는다.
const SCAN_LIMIT = 20000;
const SUGGEST_CACHE_LIMIT = 2000;
// 사전은 상품명에서 만든다. 상품이 바뀌므로 이만큼 지나면 다시 만든다.
const REFRESH_INTERVAL_MS = 30 * 60 * 1000;
// 만들기에 실패했을 때(검색 저장소 장애) 다시 두드리는 간격.
const RETRY_INTERVAL_MS = 60 * 1000;
// 붙여 쓴 말을 가를 때 조각 하나의 최소 길이. 한 글자 조각을 허용하면 아무 말이나 쪼개진다.
const MIN_SEGMENT_PIECE_LENGTH = 2;
// 이보다 짧은 말은 두 조각으로 가를 수 없다.
const MIN_SEGMENT_WORD_LENGTH = MIN_SEGMENT_PIECE_LENGTH * 2;

interface Candidate {
  word: string;
  jamo: string;
  // 로마자 표기. 고객이 한글 발음을 영어로 옮겨 치는 경우("탯밤"→tatbam)를 되돌린다.
  roman: string;
  // 이 단어를 이름에 가진 상품 수. 동점일 때 흔한 쪽을 고른다.
  freq: number;
}

// 자판만 한글로 안 바꾼 영타(dkdlvocl)는 qwertyToHangul 이 따로 잡는다. 여기는 발음을
// 옮겨 적은 검색어라 알파벳만으로 이뤄진다.
function isRomanQuery(value: string): boolean {
  return /^[a-z]+$/i.test(value);
}

@Injectable()
export class SpellCorrectionService {
  private readonly logger = new Logger(SpellCorrectionService.name);
  // 자모 길이별로 나눠 담는다. 편집 거리 d 이내면 길이 차도 d 이내라 그 구간만 보면 된다.
  private readonly byJamoLength = new Map<number, Candidate[]>();
  private readonly byRomanLength = new Map<number, Candidate[]>();
  private readonly suggestCache = new Map<string, string | null>();
  // 상품명에 낱말로 나온 말. 붙여 쓴 검색어를 어디서 띄울지 정하는 근거다.
  private vocabulary = new Set<string>();
  private ready = false;
  private lastBuiltAt = 0;
  private lastAttemptAt = 0;
  private building: Promise<void> | null = null;

  constructor(private readonly openSearchService: OpenSearchService) {}

  get candidateCount(): number {
    return [...this.byJamoLength.values()].reduce((sum, list) => sum + list.length, 0);
  }

  /**
   * 상품명을 훑어 교정 후보 사전을 만든다. 부팅 때 한 번 돌리고, 실패해도 검색은 그대로 간다
   * (교정만 꺼진다).
   */
  async buildDictionary(): Promise<void> {
    this.lastAttemptAt = Date.now();
    const index = this.openSearchService.getProductsIndex();
    const freq = new Map<string, number>();
    const vocabulary = new Set<string>();

    try {
      let searchAfter: (string | number)[] | undefined;
      let scanned = 0;

      while (scanned < SCAN_LIMIT) {
        const response = await this.openSearchService.getClient().search({
          index,
          body: {
            size: 1000,
            _source: ['name'],
            query: { term: { status: 'active' } },
            sort: [{ _id: 'asc' }],
            ...(searchAfter ? { search_after: searchAfter } : {}),
          },
        });

        const hits = response.body.hits.hits as any[];
        if (hits.length === 0) {
          break;
        }

        for (const hit of hits) {
          const words = this.nameWords(hit._source?.name ?? '');
          for (const word of words) {
            if (word.length >= MIN_SEGMENT_PIECE_LENGTH) vocabulary.add(word);
          }
          for (const word of this.candidatesOf(words)) {
            freq.set(word, (freq.get(word) ?? 0) + 1);
          }
        }
        scanned += hits.length;
        searchAfter = hits[hits.length - 1].sort;
      }
    } catch (error) {
      this.logger.warn(`교정 사전 구축 실패 — 교정 없이 검색만 동작한다: ${this.message(error)}`);
      return;
    }

    this.byJamoLength.clear();
    this.byRomanLength.clear();
    for (const [word, count] of freq) {
      const candidate: Candidate = { word, jamo: toJamo(word), roman: toRoman(word), freq: count };
      const jamoBucket = this.byJamoLength.get(candidate.jamo.length) ?? [];
      jamoBucket.push(candidate);
      this.byJamoLength.set(candidate.jamo.length, jamoBucket);

      if (candidate.roman) {
        const romanBucket = this.byRomanLength.get(candidate.roman.length) ?? [];
        romanBucket.push(candidate);
        this.byRomanLength.set(candidate.roman.length, romanBucket);
      }
    }

    this.vocabulary = vocabulary;
    // 옛 사전으로 낸 답(특히 「닮은 말 없음」)을 들고 있지 않는다.
    this.suggestCache.clear();
    this.ready = true;
    this.lastBuiltAt = Date.now();
    this.logger.log(`교정 사전 구축 완료 — 후보 ${this.candidateCount}개`);
  }

  /**
   * 사전이 없거나 낡았으면 다시 만든다. 검색할 때마다 불러도 된다 — 대개 아무 일도 하지 않는다.
   *
   * 부팅 때 한 번만 만들면, 그때 검색 저장소가 죽어 있던 프로세스는 사는 동안 붙여 쓴 검색어를
   * 못 읽고("노몬드글루" 0건) 오타도 못 고친다. 그 뒤 등록된 상품의 낱말도 영영 모른다.
   */
  refreshIfStale(): Promise<void> {
    if (this.building) {
      return this.building;
    }

    const now = Date.now();
    const stale = this.ready
      ? now - this.lastBuiltAt >= REFRESH_INTERVAL_MS
      : now - this.lastAttemptAt >= RETRY_INTERVAL_MS;
    if (!stale) {
      return Promise.resolve();
    }

    this.building = this.buildDictionary().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  /**
   * 결과가 0건인 검색어에만 부른다. 자모 편집 거리가 가까운 후보를 돌려주고, 없으면 null.
   * 후보가 진짜 결과를 내는지는 호출부가 재검색으로 확인한다 — 여기서는 "닮은 말"만 고른다.
   */
  suggest(query: string): string | null {
    const trimmed = query.trim();
    if (!this.ready || !trimmed) {
      return null;
    }

    const cached = this.suggestCache.get(trimmed);
    if (cached !== undefined) {
      return cached;
    }

    const result = isRomanQuery(trimmed) ? this.findNearestRoman(trimmed) : this.findNearest(trimmed);
    if (this.suggestCache.size >= SUGGEST_CACHE_LIMIT) {
      const oldest = this.suggestCache.keys().next().value;
      if (oldest !== undefined) {
        this.suggestCache.delete(oldest);
      }
    }
    this.suggestCache.set(trimmed, result);
    return result;
  }

  /**
   * 붙여 쓴 말을 상품명의 낱말들로 가른다. "노몬드글루" → ["노몬드", "글루"].
   * 모든 조각이 상품명에 낱말로 있어야 하고, 조각 수가 가장 적은 쪽을 고른다. 못 가르면 null.
   */
  segment(word: string): string[] | null {
    const target = word.trim().toLowerCase();
    if (!this.ready || target.length < MIN_SEGMENT_WORD_LENGTH || target.length > MAX_CANDIDATE_LENGTH * 3) {
      return null;
    }

    // best[i] = 앞 i 글자를 가르는 가장 적은 조각. 뒤 조각이 긴 쪽부터 보아 동률이면 그쪽이 남는다.
    const best: (string[] | null)[] = new Array<string[] | null>(target.length + 1).fill(null);
    best[0] = [];

    for (let end = MIN_SEGMENT_PIECE_LENGTH; end <= target.length; end++) {
      for (let start = 0; start <= end - MIN_SEGMENT_PIECE_LENGTH; start++) {
        const head = best[start];
        const piece = target.slice(start, end);
        // 말 전체를 한 조각으로 보는 것은 가른 게 아니다.
        if (!head || piece.length === target.length || !this.vocabulary.has(piece)) {
          continue;
        }
        const current = best[end];
        if (!current || head.length + 1 < current.length) {
          best[end] = [...head, piece];
        }
      }
    }

    return best[target.length];
  }

  private findNearest(query: string): string | null {
    const syllables = query.replace(/\s+/g, '').length;
    const limit = MAX_DISTANCE_BY_SYLLABLE[syllables] ?? MAX_DISTANCE;
    if (limit === 0) {
      return null;
    }

    const jamo = toJamo(query);
    let best: { word: string; distance: number; freq: number } | null = null;

    for (let length = jamo.length - limit; length <= jamo.length + limit; length++) {
      for (const candidate of this.byJamoLength.get(length) ?? []) {
        if (candidate.word === query) {
          // 상품명에 그대로 있는 말이면 교정할 이유가 없다.
          return null;
        }

        const distance = this.boundedDistance(jamo, candidate.jamo, limit);
        if (distance > limit) {
          continue;
        }
        if (!best || distance < best.distance || (distance === best.distance && candidate.freq > best.freq)) {
          best = { word: candidate.word, distance, freq: candidate.freq };
        }
      }
    }

    return best?.word ?? null;
  }

  /**
   * 발음을 영어로 옮겨 친 검색어를 되돌린다. "tatbam" → "탯밤"(taetbam, 거리 1).
   * 로마자 표기법은 사람마다 흔들리므로(ae↔a, eo↔u) 편집 거리로 흡수한다.
   */
  private findNearestRoman(query: string): string | null {
    const roman = query.toLowerCase();
    const limit = MAX_ROMAN_DISTANCE_BY_LENGTH[roman.length] ?? MAX_ROMAN_DISTANCE;
    if (limit === 0) {
      return null;
    }

    let best: { word: string; distance: number; freq: number } | null = null;

    for (let length = roman.length - limit; length <= roman.length + limit; length++) {
      for (const candidate of this.byRomanLength.get(length) ?? []) {
        const distance = this.boundedDistance(roman, candidate.roman, limit);
        if (distance > limit) {
          continue;
        }
        if (!best || distance < best.distance || (distance === best.distance && candidate.freq > best.freq)) {
          best = { word: candidate.word, distance, freq: candidate.freq };
        }
      }
    }

    return best?.word ?? null;
  }

  /** 편집 거리. limit 을 넘는 순간 포기한다 — 정확한 값이 아니라 "가까운지"만 알면 된다. */
  private boundedDistance(a: string, b: string, limit: number): number {
    if (Math.abs(a.length - b.length) > limit) {
      return limit + 1;
    }

    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

    for (let i = 1; i <= a.length; i++) {
      const current = [i, ...new Array<number>(b.length).fill(0)];
      let rowMin = i;

      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        rowMin = Math.min(rowMin, current[j]);
      }

      if (rowMin > limit) {
        return limit + 1;
      }
      previous = current;
    }

    return previous[b.length];
  }

  /** 상품명을 낱말로 자른다. 규격·모델번호는 교정 후보도, 띄어 읽을 근거도 될 이유가 없다. */
  private nameWords(name: string): string[] {
    return name
      .normalize('NFC')
      .split(/[\s/,()[\]+&]+/)
      .map((word) => word.trim().toLowerCase())
      .filter(
        (word) =>
          word.length > 0 &&
          word.length <= MAX_CANDIDATE_LENGTH &&
          // 한글이 하나라도 있어야 한다. 영문·숫자 모델번호는 자모 편집 거리로 다룰 대상이 아니다.
          /[가-힣]/.test(word) &&
          !/\d/.test(word),
      );
  }

  /** 교정 후보: 낱말과, 인접한 두 낱말을 붙인 말. */
  private candidatesOf(words: string[]): string[] {
    const candidates = words.filter((word) => word.length >= MIN_CANDIDATE_LENGTH);

    // 붙여 친 검색어("텟에프터")는 상품명이 "탯 에프터"로 띄어져 있으면 어느 단어와도
    // 가깝지 않다. 인접한 두 단어를 붙인 말도 후보로 넣어야 걸린다.
    for (let i = 0; i + 1 < words.length; i++) {
      const joined = words[i] + words[i + 1];
      if (joined.length >= MIN_CANDIDATE_LENGTH && joined.length <= MAX_CANDIDATE_LENGTH) {
        candidates.push(joined);
      }
    }

    return candidates;
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
