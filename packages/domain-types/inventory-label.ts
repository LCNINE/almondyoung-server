// 재고 라벨(SKU·로케이션)에서 라벨을 못 그린 사유와 그 화면 문구.
// Core 가 사유 코드를 정하고, 관리자 웹과 물류앱이 같은 문구로 보인다.
// 물류앱도 이 파일을 직접 가져가므로 밖을 import 하지 않는다.

export const LABEL_SKIP_REASONS = ['UNSUPPORTED_CODE', 'NO_BARCODE', 'BARCODE_TOO_WIDE', 'NOT_FOUND'] as const;

/** NO_BARCODE·NOT_FOUND 는 Core 서비스가, 나머지 둘은 라벨 템플릿이 정한다. */
export type LabelSkipReason = (typeof LABEL_SKIP_REASONS)[number];

/** 사유 문구가 붙는 자리 — «3×5 를 쓰세요» 는 1×3 SKU 라벨에서만 길이 된다. */
export type LabelSkipContext = 'sku-30x10' | 'sku-50x30' | 'location';

const SKIP_REASON_TEXT: Record<Exclude<LabelSkipReason, 'BARCODE_TOO_WIDE'>, string> = {
  UNSUPPORTED_CODE: '이 값은 아직 바코드로 찍을 수 없어요',
  NO_BARCODE: '등록된 바코드가 없어요',
  NOT_FOUND: '찾을 수 없어요',
};

export function labelSkipReasonText(reason: LabelSkipReason, context: LabelSkipContext): string {
  if (reason !== 'BARCODE_TOO_WIDE') return SKIP_REASON_TEXT[reason];
  return context === 'sku-30x10'
    ? '바코드가 길어 1×3 에 안 들어가요. 3×5 를 쓰세요'
    : '바코드가 길어 라벨에 안 들어가요';
}
