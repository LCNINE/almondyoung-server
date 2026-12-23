import { parseProductImageDirective, PRODUCT_IMAGE_DIRECTIVE_NAME } from './directive';
import { FACT_KEYS, type ExtractedFacts, type ImageKind, isRecord, toImageKind, toRecords, toText } from './draft';

export type DraftPhoto = { fileId: string; order: number; kind: ImageKind; content: string };

type NumberedText = { id: string; text: string };

export type DraftAnalysis = {
  images: { kind: ImageKind; content: string }[];
  facts: Partial<ExtractedFacts>;
  features: NumberedText[];
  usageSteps: NumberedText[];
  cautions: NumberedText[];
};

export type DraftSource = {
  analysis: DraftAnalysis;
  photos: DraftPhoto[];
  sources: Map<string, string[]>;
};

export function isShowableFile(fileId: string): boolean {
  return parseProductImageDirective({ name: PRODUCT_IMAGE_DIRECTIVE_NAME, attributes: { fileId } }).ok;
}

function readPhotos(value: unknown): DraftPhoto[] {
  const seen = new Set<string>();

  return toRecords(value)
    .map(({ fileId, order, kind, content }, index) => ({
      fileId: toText(fileId),
      order: typeof order === 'number' ? order : index,
      kind: toImageKind(kind),
      content: toText(content),
    }))
    .sort((left, right) => left.order - right.order)
    .filter(({ fileId }) => {
      const isNew = fileId !== '' && !seen.has(fileId);
      seen.add(fileId);

      return isNew;
    });
}

/** 추출 결과를 작성 단계에 넘길 모양으로 바꾼다. 옛 화면은 문장을 글자로만 보낸다. */
export function toDraftSource(result: unknown): DraftSource {
  const { images, facts, features, usageSteps, cautions } = isRecord(result) ? result : {};
  const photos = readPhotos(images);
  const orders = new Map(photos.map(({ fileId, order }) => [fileId, order]));
  const sources = new Map<string, string[]>();

  function readText(item: unknown): { text: string; fileIds: string[] } | null {
    if (typeof item === 'string') {
      return { text: item.trim(), fileIds: [] };
    }

    if (!isRecord(item) || !Array.isArray(item.sourceFileIds)) {
      return null;
    }

    const said = new Set<unknown>(item.sourceFileIds);
    const fileIds = photos.map(({ fileId }) => fileId).filter((fileId) => said.has(fileId));

    return fileIds.length > 0 ? { text: toText(item.text), fileIds } : null;
  }

  function number(letter: string, value: unknown, inPhotoOrder = false): NumberedText[] {
    const texts = (Array.isArray(value) ? value : []).flatMap((item) => {
      const read = readText(item);

      return read?.text ? [read] : [];
    });

    const firstOrder = (fileIds: string[]) => Math.min(...fileIds.map((fileId) => orders.get(fileId) ?? Infinity));

    if (inPhotoOrder && texts.every(({ fileIds }) => fileIds.length > 0)) {
      texts.sort((left, right) => firstOrder(left.fileIds) - firstOrder(right.fileIds));
    }

    return texts.map(({ text, fileIds }, index) => {
      const id = `${letter}${index + 1}`;
      sources.set(id, fileIds);

      return { id, text };
    });
  }

  const knownFacts: Partial<ExtractedFacts> = {};

  for (const key of FACT_KEYS) {
    const value = toText(isRecord(facts) ? facts[key] : '');

    if (value) {
      knownFacts[key] = value;
    }
  }

  return {
    analysis: {
      images: photos.map(({ kind, content }) => ({ kind, content })),
      facts: knownFacts,
      features: number('F', features, true),
      usageSteps: number('U', usageSteps),
      cautions: number('C', cautions),
    },
    photos: photos.filter(({ fileId }) => isShowableFile(fileId)),
    sources,
  };
}
