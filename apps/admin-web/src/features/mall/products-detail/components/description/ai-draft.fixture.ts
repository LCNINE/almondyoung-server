import {
  type ExtractedImage,
  isRecord,
  toRecords,
  toText,
} from '@packages/product-description';

export type SentDraft = {
  text: string;
  fileIds: string[];
  startOrder: number;
  images: { fileId: string; order: number }[];
};

export type DraftReply = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

const toNumber = (value: unknown) => (typeof value === 'number' ? value : -1);

export function readSent(text: string): SentDraft {
  const parsed: unknown = JSON.parse(text);
  const body = isRecord(parsed) ? parsed : {};
  const result = isRecord(body.result) ? body.result : {};

  return {
    text,
    fileIds: Array.isArray(body.fileIds) ? body.fileIds.map(toText) : [],
    startOrder: toNumber(body.startOrder),
    images: toRecords(result.images).map(({ fileId, order }) => ({
      fileId: toText(fileId),
      order: toNumber(order),
    })),
  };
}

export function reply(body: unknown, status = 200): DraftReply {
  return {
    ok: status < 400,
    status,
    json: () => Promise.resolve(body),
  };
}

export function readingOf(
  { fileIds, startOrder }: Pick<SentDraft, 'fileIds' | 'startOrder'>,
  over: Partial<ExtractedImage>[] = []
) {
  return {
    images: fileIds.map((fileId, index) => ({
      fileId,
      order: startOrder + index,
      kind: '제품컷',
      content: `${fileId} 내용`,
      sameProduct: true,
      duplicateOf: null,
      ...over[index],
    })),
    facts: {
      brand: '',
      capacity: '',
      origin: `${fileIds[0]} 나라`,
      composition: '',
      expiry: '',
      manufacturer: '',
      material: '',
      weight: '',
      dimensions: '',
    },
    factSources: { origin: [fileIds[0]] },
    features: fileIds.map((fileId) => ({
      text: `${fileId} 특징`,
      sourceFileIds: [fileId],
    })),
    usageSteps: [],
    cautions: [],
  };
}
