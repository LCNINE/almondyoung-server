import { BadRequestError } from '@app/shared';
import { LABEL_MAX_COPIES, LABEL_MAX_TOTAL, type LabelBatchResponse, type LabelSkip } from '@packages/domain-types';
import { encodeLabelImageRuns, encodeLabelRuns } from '../../../platform/label/label-document';
import type { LabelSpec } from '../../../platform/label/label-model';
import type { SvgRasterizer } from '../../../platform/label/svg-rasterizer';
import type { LabelSkipReason, Rendered } from './label-templates';

/** 라벨 ZPL 의 `^GF` 압축은 끈다 — 송장과 같은 이유(TX400 실물 확인 전). */
export const LABEL_ZPL_COMPRESS = false;
/**
 * 재고 라벨 프린터 해상도(dot/mm). 창고 라벨 칸 프린터는 300dpi 라 203dpi(8)로 보내면 0.68배로 줄어 찍혔다
 * (2026-11-24 실물: 1×3 바코드 27mm → 19mm). 송장 프린터(203dpi)는 이 값을 쓰지 않는다.
 * ponytail: 라벨 프린터가 한 종류일 때의 상수다. 해상도가 다른 라벨 프린터가 생기면 앱 설정에서 받는다.
 */
export const LABEL_DOTS_PER_MM = 12;
/** 상한 문구 — DTO 검증과 이 묶음 검사가 같이 쓴다. 웹·앱은 이 문구를 그대로 보인다. */
export const LABEL_COPIES_MESSAGE = `라벨 장수는 1~${LABEL_MAX_COPIES} 사이여야 합니다.`;
export const LABEL_TOTAL_MESSAGE = `한 번에 ${LABEL_MAX_TOTAL}장까지 찍을 수 있습니다.`;

/** 요청 한 줄. `render` 는 상한 검사를 통과한 뒤에만 부른다. */
export interface LabelCandidate {
  /** 요청이 준 id(로케이션 id·SKU id). */
  ref: string;
  /** 로케이션 코드 또는 SKU 코드. DB 에서 못 찾았으면 null. */
  code: string | null;
  copies: number;
  /** 못 그리는 사유를 이미 아는 줄(NOT_FOUND·NO_BARCODE)은 사유만 준다. */
  render: () => Rendered | { ok: false; reason: LabelSkipReason };
}

/** zpl = 앱이 프린터로 바로 보내는 명령, png = 웹이 브라우저 인쇄로 넘기는 그림(#1539). */
export type LabelFormat = LabelBatchResponse['format'];

/** 응답 모양은 웹·물류앱과 같은 원본을 쓴다 — 여기서 어긋나면 Core 빌드가 먼저 깨진다. */
export type LabelBatch = LabelBatchResponse;

/**
 * 라벨 묶음을 만든다. 장수 상한을 렌더 전에 먼저 검사하고(넘으면 400), 못 그린 줄은 사유와 함께 모은다.
 * 그릴 것이 없어도 에러가 아니다 — `data: ''` 와 `skipped` 만 돌려준다.
 */
export function buildLabelBatch(
  candidates: readonly LabelCandidate[],
  rasterizer: SvgRasterizer,
  compress: boolean = LABEL_ZPL_COMPRESS,
  format: LabelFormat = 'zpl',
): LabelBatch {
  let total = 0;
  for (const c of candidates) {
    if (!Number.isInteger(c.copies) || c.copies < 1 || c.copies > LABEL_MAX_COPIES) {
      throw new BadRequestError(LABEL_COPIES_MESSAGE);
    }
    total += c.copies;
  }
  if (total > LABEL_MAX_TOTAL) {
    throw new BadRequestError(`${LABEL_TOTAL_MESSAGE} (요청 ${total}장)`);
  }

  const runs: { spec: LabelSpec; copies: number }[] = [];
  const skipped: LabelSkip[] = [];
  let labels = 0;
  for (const c of candidates) {
    const rendered = c.render();
    if (rendered.ok) {
      runs.push({ spec: rendered.spec, copies: c.copies });
      labels += c.copies;
    } else {
      skipped.push({ ref: c.ref, code: c.code, reason: rendered.reason });
    }
  }
  if (format === 'png') {
    return { format, data: '', images: encodeLabelImageRuns(runs, rasterizer, LABEL_DOTS_PER_MM), labels, skipped };
  }
  return { format, data: encodeLabelRuns(runs, rasterizer, compress, LABEL_DOTS_PER_MM, true), labels, skipped };
}
