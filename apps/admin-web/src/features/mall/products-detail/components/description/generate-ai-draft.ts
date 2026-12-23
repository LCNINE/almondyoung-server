import { fetchWithRefresh } from '@/lib/api/fetch-with-refresh';
import {
  type ExtractedImage,
  type ExtractResult,
  IMAGES_PER_CHUNK,
  type ProductInfoSuggestion,
  chunkFileIds,
  mergeExtractResults,
  mergeKeptResults,
  readExtraction,
  toProductInfoSuggestion,
} from '@packages/product-description';

/** 한 번에 읽는 사진 묶음. 읽지 못했으면 result 가 null 이다. */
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
  suggestion: ProductInfoSuggestion;
};

async function postJson<T>(
  url: string,
  body: unknown,
  signal: AbortSignal,
  fallback: string
): Promise<T> {
  const res = await fetchWithRefresh(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
    signal,
  });
  const json: T & { message?: string } = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(json.message ?? `${fallback} (status: ${res.status})`);
  }

  return json;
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
        const { result } = await postJson<{ result: ExtractResult }>(
          '/api/proxy/ai/product-description/extract',
          { fileIds, productName, startOrder },
          signal,
          '이미지 분석에 실패했습니다.'
        );
        done += 1;
        onProgress?.(done, total);

        return { startOrder, fileIds, result };
      } catch (err) {
        if (signal.aborted) {
          throw err;
        }

        return {
          startOrder,
          fileIds,
          result: null,
          error:
            err instanceof Error ? err.message : '이미지 분석에 실패했습니다.',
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

export function listDraftPhotos(chunks: DraftChunk[]): DraftPhotoReading[] {
  const unread = new Set(
    chunks.flatMap(({ result, fileIds }) => (result ? [] : fileIds))
  );

  return mergeExtractResults(listResults(chunks)).images.map((image) => ({
    ...image,
    isRead: !unread.has(image.fileId),
  }));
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
  const { markdown, truncated, keywords } = await postJson<{
    markdown?: string;
    truncated?: boolean;
    keywords?: string[];
  }>(
    '/api/proxy/ai/product-description/compose',
    { result, productName, presetId, hint },
    signal,
    'AI 초안 생성에 실패했습니다.'
  );

  if (!markdown) {
    throw new Error('AI 초안 생성에 실패했습니다.');
  }

  return {
    markdown,
    truncated: truncated ?? false,
    keywords: keywords ?? [],
    suggestion: toProductInfoSuggestion(result),
  };
}

/** 사진을 확인하지 않고 한 번에 쓴다. 한 묶음이라도 읽지 못하면 쓰지 않는다. */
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
