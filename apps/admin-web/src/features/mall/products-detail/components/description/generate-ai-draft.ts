import { fetchWithRefresh } from '@/lib/api/fetch-with-refresh';
import {
  type ExtractedImage,
  type ExtractResult,
  IMAGES_PER_CHUNK,
  type ProductInfoSuggestion,
  chunkFileIds,
  isExtractResult,
  isRecord,
  mergeExtractResults,
  mergeKeptResults,
  readExtraction,
  toProductInfoSuggestion,
  toText,
} from '@packages/product-description';

export type DraftChunk = {
  startOrder: number;
  fileIds: string[];
  result: ExtractResult | null;
  error?: string;
};

export type DraftPhotoReading = ExtractedImage & { isRead: boolean };

export type AiDraft = {
  markdown: string;
  truncated: boolean;
  keywords: string[];
  unplaced: string[];
  suggestion: ProductInfoSuggestion;
};

const READ_FAILED = '이미지 분석에 실패했습니다.';
const WRITE_FAILED = 'AI 초안 생성에 실패했습니다.';

const NAME_LIMIT = 200;

function shortenName(name: string | undefined): string | undefined {
  return name && [...name].slice(0, NAME_LIMIT).join('');
}

async function postJson(
  url: string,
  body: unknown,
  signal: AbortSignal,
  fallback: string
): Promise<Record<string, unknown>> {
  const res = await fetchWithRefresh(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
    signal,
  });
  const json: unknown = await res.json().catch(() => null);
  const answer = isRecord(json) ? json : {};

  if (!res.ok) {
    throw new Error(
      toText(answer.message) || `${fallback} (status: ${res.status})`
    );
  }

  return answer;
}

function fillRepeated(
  images: ExtractedImage[],
  { fileIds, startOrder }: DraftChunk
): ExtractedImage[] | null {
  const isOfChunk = images.every(
    ({ fileId, order }) => fileIds[order - startOrder] === fileId
  );
  const filled = fileIds.flatMap((fileId, index) => {
    const order = startOrder + index;
    const first = images.find((image) => image.fileId === fileId);
    const own = images.find((image) => image.order === order);

    return own ?? (first ? { ...first, order, duplicateOf: fileId } : []);
  });

  return isOfChunk && filled.length === fileIds.length ? filled : null;
}

function isStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

export function splitDraftPhotos(fileIds: string[]): DraftChunk[] {
  return chunkFileIds(fileIds, IMAGES_PER_CHUNK).map((chunk, index) => ({
    startOrder: index * IMAGES_PER_CHUNK,
    fileIds: chunk,
    result: null,
  }));
}

/**
 * 아직 읽지 못한 묶음만 나란히 읽는다. 한 묶음이 실패해도 나머지는 남긴다.
 * 한 호출에 다 시키면 60초 CloudFront 타임아웃에 걸린다 — @packages/product-description 의 draft.ts 참조.
 */
export async function readDraftPhotos(
  chunks: DraftChunk[],
  {
    productName,
    signal,
    onProgress,
  }: {
    productName?: string;
    signal: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  }
): Promise<DraftChunk[]> {
  const total = chunks.filter(({ result }) => result === null).length;
  let done = 0;

  onProgress?.(done, total);

  return Promise.all(
    chunks.map(async (chunk) => {
      if (chunk.result) {
        return chunk;
      }

      const { fileIds, startOrder } = chunk;

      try {
        const { result } = await postJson(
          '/api/proxy/ai/product-description/extract',
          { fileIds, productName: shortenName(productName), startOrder },
          signal,
          READ_FAILED
        );

        const images = isExtractResult(result)
          ? fillRepeated(result.images, chunk)
          : null;

        if (!isExtractResult(result) || !images) {
          throw new Error(READ_FAILED);
        }

        done += 1;
        onProgress?.(done, total);

        return { startOrder, fileIds, result: { ...result, images } };
      } catch (err) {
        if (signal.aborted) {
          throw err;
        }

        return {
          startOrder,
          fileIds,
          result: null,
          error: err instanceof Error ? err.message : READ_FAILED,
        };
      }
    })
  );
}

function listResults(chunks: DraftChunk[]): ExtractResult[] {
  return chunks.map(
    ({ result, fileIds, startOrder }) =>
      result ??
      readExtraction(
        null,
        fileIds.map((fileId, index) => ({
          fileId,
          order: startOrder + index,
        })),
        false
      )
  );
}

function findFirst(
  photo: ExtractedImage,
  photos: ExtractedImage[],
  repeats: Map<number, number>
): ExtractedImage {
  const repeated = repeats.get(photo.order);
  const earlier = photos.find(({ fileId, order }) =>
    repeated === undefined ? fileId === photo.duplicateOf : order === repeated
  );

  return earlier && earlier.order < photo.order
    ? findFirst(earlier, photos, repeats)
    : photo;
}

export function listDraftPhotos(
  chunks: DraftChunk[],
  repeats: Map<number, number> = new Map()
): DraftPhotoReading[] {
  const { images } = mergeExtractResults(listResults(chunks));

  return images.map((image) => {
    const first = findFirst(image, images, repeats);

    return {
      ...image,
      duplicateOf: first === image ? null : first.fileId,
      isRead: chunks.some(
        ({ result, fileIds, startOrder }) =>
          result !== null &&
          image.order >= startOrder &&
          image.order < startOrder + fileIds.length
      ),
    };
  });
}

export async function writeAiDraft(
  chunks: DraftChunk[],
  leftOut: number[],
  {
    productName,
    presetId,
    hint,
    signal,
  }: {
    productName?: string;
    presetId?: string;
    hint?: string;
    signal: AbortSignal;
  }
): Promise<AiDraft> {
  const result = mergeKeptResults(listResults(chunks), leftOut);
  const { markdown, truncated, keywords, unplaced } = await postJson(
    '/api/proxy/ai/product-description/compose',
    { result, productName: shortenName(productName), presetId, hint },
    signal,
    WRITE_FAILED
  );

  if (
    typeof markdown !== 'string' ||
    !markdown.trim() ||
    (truncated !== undefined && typeof truncated !== 'boolean') ||
    (keywords !== undefined && !isStrings(keywords)) ||
    (unplaced !== undefined && !isStrings(unplaced))
  ) {
    throw new Error(WRITE_FAILED);
  }

  return {
    markdown,
    truncated: truncated ?? false,
    keywords: keywords ?? [],
    unplaced: unplaced ?? [],
    suggestion: toProductInfoSuggestion(result),
  };
}

export function toUnplacedNotice(count: number): string | null {
  return count > 0
    ? `사진 ${count}장은 넣지 못했어요. 직접 넣어 주세요.`
    : null;
}

export async function generateAiDraft({
  fileIds,
  productName,
  hint,
}: {
  fileIds: string[];
  productName?: string;
  hint?: string;
}): Promise<AiDraft> {
  const { signal } = new AbortController();
  const chunks = await readDraftPhotos(splitDraftPhotos(fileIds), {
    productName,
    signal,
  });
  const failed = chunks.find(({ result }) => result === null);

  if (failed) {
    throw new Error(failed.error);
  }

  return writeAiDraft(chunks, [], { productName, hint, signal });
}
