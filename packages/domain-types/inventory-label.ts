// 재고 라벨(SKU·로케이션) 요청 상한·응답 모양과, 라벨을 못 그린 사유의 화면 문구.
// Core 가 판정하고 응답을 만들며, 관리자 웹과 물류앱이 같은 값·같은 모양으로 읽는다.
// 물류앱도 이 파일을 직접 가져가므로 밖을 import 하지 않는다.

/** 항목 하나의 장수 상한. */
export const LABEL_MAX_COPIES = 200;

/** 한 요청이 찍을 수 있는 라벨 장수(장수 포함) 상한. */
export const LABEL_MAX_TOTAL = 500;

export const LABEL_SKIP_REASONS = ['UNSUPPORTED_CODE', 'NO_BARCODE', 'BARCODE_TOO_WIDE', 'NOT_FOUND'] as const;

/** NO_BARCODE·NOT_FOUND 는 Core 서비스가, 나머지 둘은 라벨 템플릿이 정한다. */
export type LabelSkipReason = (typeof LABEL_SKIP_REASONS)[number];

/** SKU 라벨 크기. 30×10 mm = 1×3, 50×30 mm = 3×5. */
export type SkuLabelSize = '30x10' | '50x30';

/** 못 그린 줄. `ref` 는 요청이 준 id, `code` 는 못 찾았으면 null. */
export interface LabelSkip {
  ref: string;
  code: string | null;
  reason: LabelSkipReason;
}

/** 브라우저 인쇄용 라벨 한 종류. png 는 1비트 PNG base64 이고 픽셀 하나가 라벨 프린터 dot 하나다. */
export interface LabelImage {
  widthMm: number;
  heightMm: number;
  copies: number;
  png: string;
}

/** format 을 안 주거나 'zpl' 로 부른 응답 — 프린터로 바로 보낼 명령. 그릴 게 없으면 data 가 ''. */
export interface ZplLabelBatch {
  format: 'zpl';
  data: string;
  labels: number;
  skipped: LabelSkip[];
}

/** format: 'png' 로 부른 응답 — data 는 언제나 '' 이고 그림은 images 에 온다. */
export interface PngLabelBatch {
  format: 'png';
  data: string;
  images: LabelImage[];
  labels: number;
  skipped: LabelSkip[];
}

/** POST /inventory/labels/{skus,locations} 응답. */
export type LabelBatchResponse = ZplLabelBatch | PngLabelBatch;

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
