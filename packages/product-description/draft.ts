/**
 * AI 초안은 두 단계로 나뉜다.
 *
 *   1) 추출 — 이미지를 8장씩 나눠 병렬로 보내고, 이미지에서 읽어낸 사실만 JSON 으로 받는다.
 *   2) 작성 — 추출 결과를 합쳐 마크다운 상세페이지를 한 번에 쓴다.
 *
 * 한 번에 다 시키면 호출 하나가 60초를 넘어 CloudFront 가 끊는다. 출력 토큰 수가
 * 소요 시간을 지배하므로, "짧은 추출 여러 번 + 긴 작성 한 번" 으로 쪼개면 각 호출이
 * 벽 아래로 내려온다. 이미지 20장·20MB 제약도 청크 단위가 되어 자연히 풀린다.
 */

/**
 * 한 번의 추출 호출에 넣는 이미지 장수. 서버(_lib/images.ts)의 IMAGES_PER_CHUNK 와
 * 같은 값이어야 한다 — 넘기면 서버가 400 으로 막는다.
 */
export const IMAGES_PER_CHUNK = 8;

export function chunkFileIds(fileIds: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < fileIds.length; i += size) {
    chunks.push(fileIds.slice(i, i + size));
  }
  return chunks;
}

export const IMAGE_KINDS = ['제품컷', '스펙표', '사용예시', '옵션색상', '브랜드소개', '구성품', '기타'] as const;

export type ImageKind = (typeof IMAGE_KINDS)[number];

export type ExtractedImage = {
  fileId: string;
  /** 고른 순서. 0 부터 시작하고 청크를 넘어 이어진다. */
  order: number;
  kind: ImageKind;
  /** 이미지에서 읽어낸 내용을 한국어로 옮긴 것. */
  content: string;
  sameProduct: boolean;
  /** 먼저 고른 같은 사진의 fileId */
  duplicateOf: string | null;
};

export type SourcedText = { text: string; sourceFileIds: string[] };

/** 모르는 항목은 빈 문자열. */
export type ExtractedFacts = {
  brand: string;
  capacity: string;
  origin: string;
  composition: string;
  expiry: string;
  manufacturer: string;
  material: string;
  weight: string;
  dimensions: string;
};

export const FACT_KEYS = [
  'brand',
  'capacity',
  'origin',
  'composition',
  'expiry',
  'manufacturer',
  'material',
  'weight',
  'dimensions',
] as const;

export type FactSources = Partial<Record<keyof ExtractedFacts, string[]>>;

export type ExtractResult = {
  images: ExtractedImage[];
  facts: ExtractedFacts;
  factSources: FactSources;
  features: SourcedText[];
  usageSteps: SourcedText[];
  cautions: SourcedText[];
};

export type LegacyExtractResult = {
  images: Pick<ExtractedImage, 'fileId' | 'kind' | 'content'>[];
  facts: ExtractedFacts;
  features: string[];
  usageSteps: string[];
  cautions: string[];
};

const photoNumbers = { type: 'array', items: { type: 'integer' } } as const;

const sourcedTexts = {
  type: 'array',
  items: {
    type: 'object',
    properties: { text: { type: 'string' }, photos: photoNumbers },
    required: ['text', 'photos'],
    additionalProperties: false,
  },
} as const;

/** Claude 구조화 출력용 스키마. 사진은 fileId 가 아니라 `사진 N` 의 번호로 가리킨다. */
export const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    images: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          photo: { type: 'integer' },
          kind: { type: 'string', enum: [...IMAGE_KINDS] },
          content: { type: 'string' },
          sameProduct: { type: 'boolean' },
          duplicateOf: { type: 'integer' },
        },
        required: ['photo', 'kind', 'content', 'sameProduct', 'duplicateOf'],
        additionalProperties: false,
      },
    },
    facts: {
      type: 'object',
      properties: Object.fromEntries(FACT_KEYS.map((key) => [key, { type: 'string' }])),
      required: [...FACT_KEYS],
      additionalProperties: false,
    },
    factSources: {
      type: 'object',
      properties: Object.fromEntries(FACT_KEYS.map((key) => [key, photoNumbers])),
      required: [...FACT_KEYS],
      additionalProperties: false,
    },
    features: sourcedTexts,
    usageSteps: sourcedTexts,
    cautions: sourcedTexts,
  },
  required: ['images', 'facts', 'factSources', 'features', 'usageSteps', 'cautions'],
  additionalProperties: false,
};

const EMPTY_FACTS: ExtractedFacts = {
  brand: '',
  capacity: '',
  origin: '',
  composition: '',
  expiry: '',
  manufacturer: '',
  material: '',
  weight: '',
  dimensions: '',
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function toImageKind(value: unknown): ImageKind {
  return IMAGE_KINDS.find((kind) => kind === value) ?? '기타';
}

export function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function readExtraction(
  raw: unknown,
  photos: { fileId: string; order: number }[],
  hasProductName: boolean,
): ExtractResult {
  const answer = isRecord(raw) ? raw : {};
  const saidImages = toRecords(answer.images);
  const byNumber = new Map(photos.map((photo) => [photo.order + 1, photo]));

  const images = photos.map(({ fileId, order }): ExtractedImage => {
    const said = saidImages.find(({ photo }) => photo === order + 1);
    const earlier = Array.from(byNumber.values()).find((photo) => photo.order + 1 === said?.duplicateOf);

    return {
      fileId,
      order,
      kind: toImageKind(said?.kind),
      content: toText(said?.content),
      sameProduct: !hasProductName || said?.sameProduct !== false,
      duplicateOf: earlier && earlier.order < order ? earlier.fileId : null,
    };
  });

  function toSources(numbers: unknown): string[] {
    const said = new Set<unknown>(Array.isArray(numbers) ? numbers : []);

    return images.filter(({ order }) => said.has(order + 1)).map(({ fileId }) => fileId);
  }

  function toSourcedTexts(value: unknown): SourcedText[] {
    return toRecords(value)
      .map((item) => ({ text: toText(item.text), sourceFileIds: toSources(item.photos) }))
      .filter(({ text, sourceFileIds }) => text !== '' && sourceFileIds.length > 0);
  }

  const facts = { ...EMPTY_FACTS };
  const factSources: FactSources = {};
  const saidFacts = isRecord(answer.facts) ? answer.facts : {};
  const saidSources = isRecord(answer.factSources) ? answer.factSources : {};

  for (const key of FACT_KEYS) {
    const sources = toSources(saidSources[key]);

    facts[key] = toText(saidFacts[key]);

    if (facts[key] && sources.length > 0) {
      factSources[key] = sources;
    }
  }

  return {
    images,
    facts,
    factSources,
    features: toSourcedTexts(answer.features),
    usageSteps: toSourcedTexts(answer.usageSteps),
    cautions: toSourcedTexts(answer.cautions),
  };
}

export function toLegacyExtractResult(result: ExtractResult): LegacyExtractResult {
  const toTexts = (texts: SourcedText[]) => texts.map(({ text }) => text);

  return {
    images: result.images.map(({ fileId, kind, content }) => ({ fileId, kind, content })),
    facts: result.facts,
    features: toTexts(result.features),
    usageSteps: toTexts(result.usageSteps),
    cautions: toTexts(result.cautions),
  };
}

function union(left: string[] = [], right: string[] = []): string[] {
  return Array.from(new Set([...left, ...right]));
}

function mergeTexts(lists: SourcedText[][]): SourcedText[] {
  const merged = new Map<string, SourcedText>();

  for (const { text, sourceFileIds } of lists.flat()) {
    const key = text.trim();

    merged.set(key, { text: key, sourceFileIds: union(merged.get(key)?.sourceFileIds, sourceFileIds) });
  }

  return Array.from(merged.values());
}

function markRepeated(images: ExtractedImage[]): ExtractedImage[] {
  const seen = new Set<string>();

  return images.map((image) => {
    const isRepeated = seen.has(image.fileId);
    seen.add(image.fileId);

    return isRepeated ? { ...image, duplicateOf: image.fileId } : image;
  });
}

/**
 * 청크별 추출 결과를 하나로 합친다. facts 는 먼저 값이 채워진 청크가 이긴다 —
 * 같은 항목을 여러 이미지가 말하면 대개 같은 값이고, 다르면 앞 이미지가 대표 컷이다.
 */
export function mergeExtractResults(results: ExtractResult[]): ExtractResult {
  const facts = { ...EMPTY_FACTS };
  const factSources: FactSources = {};

  for (const result of results) {
    for (const key of FACT_KEYS) {
      const value = result.facts[key];
      const sources = result.factSources[key];

      if (!facts[key]) {
        facts[key] = value;
      }

      if (value && value === facts[key] && sources) {
        factSources[key] = union(factSources[key], sources);
      }
    }
  }

  return {
    images: markRepeated(results.flatMap(({ images }) => images).sort((left, right) => left.order - right.order)),
    facts,
    factSources,
    features: mergeTexts(results.map(({ features }) => features)),
    usageSteps: mergeTexts(results.map(({ usageSteps }) => usageSteps)),
    cautions: mergeTexts(results.map(({ cautions }) => cautions)),
  };
}

function keepImages(result: ExtractResult, leftOut: number[], kept: Set<string>): ExtractResult {
  const isKept = (fileId: string) => kept.has(fileId);
  const images = result.images.filter(({ order }) => !leftOut.includes(order));
  const isWhole = result.images.every(({ fileId }) => isKept(fileId));
  const facts = { ...result.facts };
  const factSources: FactSources = {};

  for (const key of FACT_KEYS) {
    const sources = (result.factSources[key] ?? []).filter(isKept);

    if (sources.length > 0) {
      factSources[key] = sources;
    } else if (!isWhole) {
      facts[key] = '';
    }
  }

  const keepTexts = (texts: SourcedText[]) =>
    texts
      .map(({ text, sourceFileIds }) => ({ text, sourceFileIds: sourceFileIds.filter(isKept) }))
      .filter(({ sourceFileIds }) => sourceFileIds.length > 0);

  return {
    images,
    facts,
    factSources,
    features: keepTexts(result.features),
    usageSteps: keepTexts(result.usageSteps),
    cautions: keepTexts(result.cautions),
  };
}

export function mergeKeptResults(results: ExtractResult[], leftOut: number[]): ExtractResult {
  const kept = new Set(
    results.flatMap(({ images }) => images.filter(({ order }) => !leftOut.includes(order)).map(({ fileId }) => fileId)),
  );

  return mergeExtractResults(results.map((result) => keepImages(result, leftOut, kept)));
}

export function suggestLeftOut(images: ExtractedImage[]): number[] {
  return images
    .filter(({ sameProduct, duplicateOf }) => !sameProduct || duplicateOf !== null)
    .map(({ order }) => order);
}

function isListOf(value: unknown, matches: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(matches);
}

const isString = (value: unknown) => typeof value === 'string';

const isSourcedText = (value: unknown) =>
  isRecord(value) && isString(value.text) && isListOf(value.sourceFileIds, isString);

const isExtractedImage = (value: unknown) =>
  isRecord(value) &&
  isString(value.fileId) &&
  typeof value.order === 'number' &&
  IMAGE_KINDS.some((kind) => kind === value.kind) &&
  isString(value.content) &&
  typeof value.sameProduct === 'boolean' &&
  (value.duplicateOf === null || isString(value.duplicateOf));

export function isExtractResult(value: unknown): value is ExtractResult {
  if (!isRecord(value)) {
    return false;
  }

  const { images, facts, factSources, features, usageSteps, cautions } = value;

  return (
    isListOf(images, isExtractedImage) &&
    isRecord(facts) &&
    FACT_KEYS.every((key) => isString(facts[key])) &&
    isRecord(factSources) &&
    Object.values(factSources).every((sources) => isListOf(sources, isString)) &&
    [features, usageSteps, cautions].every((texts) => isListOf(texts, isSourcedText))
  );
}
