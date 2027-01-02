import { BadRequestError } from '@app/shared';

export const SHORT_REASONS = ['not_arrived', 'later', 'damaged'] as const;
export const OVER_REASONS = ['extra', 'wrong_item'] as const;
export const INSPECTION_REASONS = [...SHORT_REASONS, ...OVER_REASONS] as const;

export type ShortReason = (typeof SHORT_REASONS)[number];
export type OverReason = (typeof OVER_REASONS)[number];
export type InspectionReason = ShortReason | OverReason;
export type DiscrepancyKind = 'short' | 'over';

export interface InspectionLineInput {
  skuId: string;
  outstanding: number;
  countedQty: number;
  reason?: InspectionReason;
}

export interface InspectionDiscrepancy {
  skuId: string;
  kind: DiscrepancyKind;
  reason: InspectionReason;
  quantity: number;
}

export interface InspectionPlan {
  receive: { skuId: string; quantity: number }[];
  extra: { skuId: string; quantity: number }[];
  discrepancies: InspectionDiscrepancy[];
}

function isShortReason(reason: InspectionReason | undefined): reason is ShortReason {
  return SHORT_REASONS.some((candidate) => candidate === reason);
}

function isOverReason(reason: InspectionReason | undefined): reason is OverReason {
  return OVER_REASONS.some((candidate) => candidate === reason);
}

function recheck(skuId: string): BadRequestError {
  return new BadRequestError(`남은 수량이 바뀌었거나 사유가 없어요. 다시 확인해 주세요: ${skuId}`);
}

export function planInspection(lines: InspectionLineInput[]): InspectionPlan {
  const plan: InspectionPlan = { receive: [], extra: [], discrepancies: [] };

  for (const line of lines) {
    if (line.countedQty < 0) throw new BadRequestError('수량은 0 이상이어야 합니다');

    const received = Math.min(line.countedQty, line.outstanding);
    if (received > 0) plan.receive.push({ skuId: line.skuId, quantity: received });

    const diff = line.countedQty - line.outstanding;
    if (diff < 0) {
      if (!isShortReason(line.reason)) throw recheck(line.skuId);

      plan.discrepancies.push({ skuId: line.skuId, kind: 'short', reason: line.reason, quantity: -diff });
    }

    if (diff > 0) {
      if (!isOverReason(line.reason)) throw recheck(line.skuId);

      if (line.reason === 'extra') plan.extra.push({ skuId: line.skuId, quantity: diff });
      plan.discrepancies.push({ skuId: line.skuId, kind: 'over', reason: line.reason, quantity: diff });
    }
  }

  return plan;
}
