import { Injectable, OnModuleInit } from '@nestjs/common';
import { getAnthropicClient } from './anthropic';
import { composeProductDescription } from './compose';
import { extractProductFacts } from './extract';
import { loadMarkdownParser } from './parse-markdown';
import type { ComposeDescriptionDto } from '../dto/compose-description.dto';
import type { ExtractFactsDto } from '../dto/extract-facts.dto';

export type CallContext = {
  /** Core 의 프롬프트 양식을 읽을 때 실을 인증. 부른 사람의 것을 그대로 쓴다. */
  authHeaders: Record<string, string>;
  signal: AbortSignal;
};

/**
 * 상품 상세설명 초안의 두 단계.
 *
 * 두 함수가 웹 표준 `Response` 를 돌려주는 것은 의도다 — 어시스턴트의
 * write_product_description 도구가 HTTP 를 타지 않고 같은 함수를 직접 부른다.
 */
@Injectable()
export class ProductDescriptionService implements OnModuleInit {
  async onModuleInit(): Promise<void> {
    try {
      await loadMarkdownParser();
    } catch (cause) {
      throw new Error(
        `마크다운 파서를 불러오지 못해 AI 앱을 띄우지 않습니다. 이미지의 unified, remark-* 설치와 Node 버전(${process.version}, 22.12 이상 필요)을 확인해 주세요.`,
        { cause },
      );
    }
  }

  extract({ fileIds, productName, startOrder }: ExtractFactsDto, ctx: CallContext): Promise<Response> {
    return extractProductFacts(getAnthropicClient(), fileIds, { productName, startOrder }, ctx.signal);
  }

  compose(dto: ComposeDescriptionDto, ctx: CallContext): Promise<Response> {
    return composeProductDescription(getAnthropicClient(), dto, ctx);
  }
}
