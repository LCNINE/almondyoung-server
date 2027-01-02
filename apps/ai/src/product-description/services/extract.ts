import type Anthropic from '@anthropic-ai/sdk';
import {
  EXTRACT_PROMPT,
  EXTRACT_SCHEMA,
  isRecord,
  readExtraction,
  toLegacyExtractResult,
} from '@packages/product-description';
import { MODEL, logUsage, toAnthropicErrorResponse } from './anthropic';
import { IMAGES_PER_CHUNK, type LoadedImage, loadImageChunk, toImageBlocks } from './images';

export type ExtractOptions = {
  productName?: string;
  /** 첫 사진의 순서(0부터). 없으면 옛 화면의 요청이라 옛 모양으로 돌려준다. */
  startOrder?: number;
};

export async function extractProductFacts(
  client: Anthropic,
  fileIds: string[],
  { productName, startOrder }: ExtractOptions,
  signal?: AbortSignal,
): Promise<Response> {
  if (fileIds.length === 0) {
    return Response.json({ message: '이미지를 1장 이상 첨부해주세요.' }, { status: 400 });
  }
  if (fileIds.length > IMAGES_PER_CHUNK) {
    return Response.json(
      {
        message: `한 번에 분석할 수 있는 이미지는 ${IMAGES_PER_CHUNK}장까지입니다.`,
      },
      { status: 400 },
    );
  }

  const firstOrder = startOrder ?? 0;
  const photos = fileIds
    .map((fileId, index) => ({ fileId, order: firstOrder + index }))
    .filter(({ fileId }, index) => fileIds.indexOf(fileId) === index);

  let images: LoadedImage[];
  try {
    images = await loadImageChunk(photos.map(({ fileId }) => fileId));
  } catch (err) {
    console.error('[ai/product-description] 이미지 로드 실패', {
      fileIds,
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json(
      {
        message: err instanceof Error ? err.message : '이미지 로드에 실패했습니다.',
      },
      { status: 400 },
    );
  }

  const imageBlocks = toImageBlocks(images);
  const name = productName?.trim();

  try {
    const message = await client.messages.create(
      {
        model: MODEL,
        max_tokens: 8000,
        // 추출은 판단보다 옮겨적기에 가깝다. 스펙표를 놓치기 시작하면 'medium' 으로 올린다.
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: EXTRACT_SCHEMA },
        },
        system: EXTRACT_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              ...photos.flatMap(({ order }, index) => [
                { type: 'text' as const, text: `사진 ${order + 1}:` },
                imageBlocks[index],
              ]),
              {
                type: 'text' as const,
                text: `${name ? `상품명: ${name}\n\n` : ''}각 사진에서 사실을 뽑아주세요.`,
              },
            ],
          },
        ],
      },
      { signal },
    );

    logUsage('extract', message.usage, { images: images.length });

    if (message.stop_reason === 'refusal') {
      return Response.json(
        {
          message: 'AI 가 이 이미지를 처리하지 않았습니다. 다른 이미지로 시도해주세요.',
        },
        { status: 422 },
      );
    }

    const raw = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();

    if (!raw) {
      return Response.json({ message: '이미지 분석 결과가 비어 있습니다.' }, { status: 502 });
    }

    // 구조화 출력이라 형식은 보장되지만, max_tokens 로 잘리면 JSON 이 미완성으로 온다.
    const answer = parseJson(raw);

    if (!isRecord(answer)) {
      console.error('[ai/product-description] 추출 JSON 파싱 실패', {
        stopReason: message.stop_reason,
        length: raw.length,
      });
      return Response.json(
        {
          message: '이미지 분석 결과를 읽지 못했습니다. 장수를 줄여 다시 시도해주세요.',
        },
        { status: 502 },
      );
    }

    const result = readExtraction(answer, photos, Boolean(name));

    return Response.json({ result: startOrder === undefined ? toLegacyExtractResult(result) : result });
  } catch (err) {
    const mapped = toAnthropicErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
