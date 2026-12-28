import {
  type DescriptionNode,
  endOf,
  readProductImage,
  startOf,
} from '@packages/product-description';
import { z } from 'zod';
import { toUnplacedNotice } from '@/features/mall/products-detail/components/description/generate-ai-draft';
import { parseProductDescription } from '@/features/mall/products-detail/components/description/parse-product-description';
import {
  isValidPrice,
  type DiscountPct,
  type PickedAxes,
} from '../publish/publish-model';
import type { PriceMethod } from './kind-defaults';

export type PageStep = 1 | 2 | 3 | 4;

export const DESCRIPTION_MAX = 5000;

export type FittedDescription = {
  text: string;
  truncated: boolean;
  lostPhotos: number;
};

function photosOf(node: DescriptionNode): DescriptionNode[] {
  return node.type === 'image' || readProductImage(node)
    ? [node]
    : (node.children ?? []).flatMap(photosOf);
}

export function fitDescription(text: string): FittedDescription {
  if (text.length <= DESCRIPTION_MAX) {
    return { text, truncated: false, lostPhotos: 0 };
  }

  const lost = photosOf(parseProductDescription(text)).filter(
    (photo) => endOf(photo) > DESCRIPTION_MAX
  );
  const end =
    lost.length > 0
      ? Math.min(DESCRIPTION_MAX, startOf(lost[0]))
      : DESCRIPTION_MAX;

  return {
    text: text.slice(0, end).trimEnd(),
    truncated: true,
    lostPhotos: lost.length,
  };
}

export function toAiDraftNotice(
  { truncated, lostPhotos }: FittedDescription,
  unplaced: string[]
): string | null {
  const notices = [
    truncated
      ? `AI 초안이 ${DESCRIPTION_MAX}자를 넘어 뒷부분을 잘랐어요. 확인해 주세요.`
      : null,
    toUnplacedNotice(unplaced.length + lostPhotos),
  ];

  return notices.filter(Boolean).join(' ') || null;
}

export interface PageDraft {
  version: 2;
  step: PageStep;
  name: string;
  shippingGroupCode: string;
  picked: PickedAxes;
  priceMethod: PriceMethod;
  discountPct: DiscountPct;
  edited: Record<string, number>;
  off: string[];
  description: string;
  // 검사 단계를 통과할 때 본 템플릿의 updatedAt. 게시 직전에 다시 읽은 값과 다르면 디자인이 바뀐 것이다
  checkedUpdatedAt?: string;
  // 상품은 만들었는데 템플릿 연결이 남은 경우, 다시 열면 연결만 다시 시도한다
  pendingMasterId?: string;
  // 그 상품을 만들 때 쓴 템플릿의 updatedAt
  pendingTemplateUpdatedAt?: string;
}

const draftSchema = z.object({
  version: z.literal(2),
  step: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  name: z.string(),
  shippingGroupCode: z.string(),
  picked: z.object({
    papers: z.array(z.number()),
    colors: z.array(z.number()),
    qtys: z.array(z.number()),
  }),
  priceMethod: z.union([
    z.literal('table'),
    z.literal(2),
    z.literal(2.5),
    z.literal(3),
  ]),
  discountPct: z.union([z.literal(0), z.literal(5), z.literal(10)]),
  edited: z.record(z.string(), z.unknown()),
  off: z.array(z.string()),
  description: z.string(),
  checkedUpdatedAt: z.string().min(1).optional(),
  pendingMasterId: z.string().min(1).optional(),
  pendingTemplateUpdatedAt: z.string().min(1).optional(),
});

export const pageDraftKey = (templateId: string): string =>
  `almond-publish-page:${templateId}`;

export function loadPageDraft(templateId: string): PageDraft | null {
  try {
    const raw = window.localStorage.getItem(pageDraftKey(templateId));
    if (!raw) return null;

    const parsed = draftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;

    // 직접 고친 가격 중 core 가 받지 않는 값(소수·0 이하)은 버린다
    const edited: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed.data.edited)) {
      if (typeof value === 'number' && isValidPrice(value)) edited[key] = value;
    }

    return {
      ...parsed.data,
      edited,
      description: fitDescription(parsed.data.description).text,
    };
  } catch {
    return null;
  }
}

export function savePageDraft(templateId: string, draft: PageDraft): void {
  try {
    window.localStorage.setItem(
      pageDraftKey(templateId),
      JSON.stringify(draft)
    );
  } catch {
    // 저장소를 못 쓰면 임시 저장만 건너뛴다
  }
}

export function clearPageDraft(templateId: string): void {
  try {
    window.localStorage.removeItem(pageDraftKey(templateId));
  } catch {
    // 저장소를 못 쓰면 지울 것도 없다
  }
}
