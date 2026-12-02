import type { LabelSkipReason } from '@/lib/api/domains/inventory/labels.client';

/** 사유 문구가 붙는 자리 — «3×5 를 쓰세요» 는 1×3 SKU 라벨에서만 길이 된다(물류앱 문구와 같다). */
export type SkipContext = 'sku-30x10' | 'sku-50x30' | 'location';

const SKIP_REASON_TEXT: Record<Exclude<LabelSkipReason, 'BARCODE_TOO_WIDE'>, string> = {
  UNSUPPORTED_CODE: '이 값은 아직 바코드로 찍을 수 없어요',
  NO_BARCODE: '등록된 바코드가 없어요',
  NOT_FOUND: '찾을 수 없어요',
};

export function skipReasonText(reason: LabelSkipReason, context: SkipContext): string {
  if (reason !== 'BARCODE_TOO_WIDE') return SKIP_REASON_TEXT[reason];
  return context === 'sku-30x10'
    ? '바코드가 길어 1×3 에 안 들어가요. 3×5 를 쓰세요'
    : '바코드가 길어 라벨에 안 들어가요';
}
