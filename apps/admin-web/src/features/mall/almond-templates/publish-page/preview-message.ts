import type { ShippingFeePolicy } from '@/lib/api/domains/medusa/shipping-groups';
import type { PrintOptionLabelsDto } from '@/lib/types/dto/print-catalog';

export const PREVIEW_WINDOW_NAME = 'almond-publish-preview';
export const PREVIEW_READY = 'almond-publish-preview:ready';
export const PREVIEW_DRAFT = 'almond-publish-preview:draft';

// 스토어프론트 미리보기는 이 키만 정확히 받고, 하나라도 더 있으면 버린다
export interface PreviewDraft {
  name: string;
  priceFrom: number | null;
  shippingFee: number | null;
  options: { group: string; values: string[] }[];
  description: string;
}

export interface PreviewDraftMessage {
  type: typeof PREVIEW_DRAFT;
  draft: PreviewDraft;
}

export function storefrontOrigin(storefrontUrl: string): string | null {
  try {
    return new URL(storefrontUrl).origin;
  } catch {
    return null;
  }
}

export function previewUrl(
  storefrontUrl: string,
  country: string,
  templateId: string
): string | null {
  const base = storefrontUrl.replace(/\/+$/, '');
  if (!storefrontOrigin(base)) return null;

  return `${base}/${country}/almond-template/preview?${new URLSearchParams({ template: templateId }).toString()}`;
}

// 고정 배송비일 때만 금액이 하나로 정해진다
export function shippingFeeOf(
  policy: ShippingFeePolicy | undefined
): number | null {
  return policy?.type === 'flat' ? policy.baseFee : null;
}

const unique = (values: string[]): string[] => [...new Set(values)];

export function buildPreviewDraft(input: {
  name: string;
  description: string;
  shippingFee: number | null;
  selling: { price: number; labels: PrintOptionLabelsDto }[];
}): PreviewDraft {
  const { selling } = input;
  const prices = selling.map((s) => s.price);
  const extraGroups = unique(
    selling.flatMap((s) => s.labels.extras?.map((e) => e.group) ?? [])
  );
  const options = [
    { group: '용지', values: unique(selling.map((s) => s.labels.paper)) },
    { group: '면', values: unique(selling.map((s) => s.labels.side)) },
    { group: '수량', values: unique(selling.map((s) => s.labels.qty)) },
    ...extraGroups.map((group) => ({
      group,
      values: unique(
        selling.flatMap(
          (s) =>
            s.labels.extras
              ?.filter((e) => e.group === group)
              .map((e) => e.value) ?? []
        )
      ),
    })),
  ].filter((o) => o.values.length > 0);

  return {
    name: input.name.trim(),
    priceFrom: prices.length > 0 ? Math.min(...prices) : null,
    shippingFee: input.shippingFee,
    options,
    description: input.description,
  };
}

export function previewDraftMessage(draft: PreviewDraft): PreviewDraftMessage {
  return { type: PREVIEW_DRAFT, draft };
}

// 미리보기 창이 준비됐다는 신호는 그 창이, 스토어프론트 출처로 보낸 것만 믿는다
export function isPreviewReady(
  event: { origin: string; data: unknown; source: unknown },
  allowedOrigin: string | null,
  previewWindow: unknown
): boolean {
  if (!allowedOrigin || event.origin !== allowedOrigin) return false;
  if (!previewWindow || event.source !== previewWindow) return false;

  const { data } = event;

  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    data.type === PREVIEW_READY
  );
}
