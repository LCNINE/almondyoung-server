import type {
  InspectionReason,
  PurchaseOrderDiscrepancySummaryDto,
  PurchaseOrderInspectionDiscrepancyDto,
  PurchaseOrderInspectionDto,
} from '@/lib/types/dto/inventory';

export const REASON_LABELS: Record<InspectionReason, string> = {
  not_arrived: '덜 왔어요',
  later: '나중에 와요',
  damaged: '파손',
  extra: '더 왔어요',
  wrong_item: '다른 상품',
};

export const HANDLING_LABELS: Record<InspectionReason, string> = {
  not_arrived: '남은 수량 열어 둠',
  later: '남은 수량 열어 둠',
  damaged: '입고하지 않음 · 남은 수량 열어 둠',
  extra: '발주 외 입고로 적치 대기에 들어감',
  wrong_item: '입고하지 않음 · 현장에 따로 보관',
};

const SHORT_WORDS: Record<InspectionReason, string> = {
  not_arrived: '덜 옴',
  later: '나중에 와요',
  damaged: '파손',
  extra: '더 옴',
  wrong_item: '다른 상품',
};

const KST_DAY = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' });

export function kstMonthDay(iso: string): string {
  const parts = KST_DAY.formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';

  return `${part('month')}/${part('day')}`;
}

export function summaryCell(summary: PurchaseOrderDiscrepancySummaryDto | null | undefined) {
  if (!summary || summary.discrepancyCount === 0) return null;

  const sent = summary.unnotifiedCount === 0;
  const amounts = [
    summary.shortQty > 0 ? `부족 ${summary.shortQty}` : null,
    summary.overQty > 0 ? `초과 ${summary.overQty}` : null,
  ].filter(Boolean);

  return {
    text: `차이 ${summary.discrepancyCount}건 · ${sent ? '전달함' : '미전달'}`,
    sent,
    sub: [...amounts, kstMonthDay(summary.lastInspectedAt)].join(' · '),
  };
}

function messagePart(d: PurchaseOrderInspectionDiscrepancyDto): string {
  switch (d.reason) {
    case 'not_arrived':
      return `${d.quantity}개 덜 옴`;
    case 'damaged':
      return `${d.quantity}개 파손`;
    case 'later':
      return `${d.quantity}개 아직 안 옴 (추후 도착 예정이면 날짜 알려 주세요)`;
    case 'extra':
      return `${d.quantity}개 더 옴`;
    case 'wrong_item':
      return `발주와 다른 상품 ${d.quantity}개 왔어요 (회수 방법 알려 주세요)`;
  }
}

function bySku(discrepancies: PurchaseOrderInspectionDiscrepancyDto[]) {
  const groups = new Map<string, PurchaseOrderInspectionDiscrepancyDto[]>();
  for (const d of discrepancies) groups.set(d.skuId, [...(groups.get(d.skuId) ?? []), d]);

  return [...groups.values()];
}

/** 발주처에 붙여 넣을 문구 — 화면에서만 만든다 */
export function supplierMessage(poId: string, inspection: PurchaseOrderInspectionDto): string {
  const lines = bySku(inspection.discrepancies).map(
    (group) => `- ${group[0].skuName}: ${group.map(messagePart).join(', ')}`
  );

  return [`[발주 ${poId.slice(0, 8)}] ${kstMonthDay(inspection.inspectedAt)} 입고 검수 결과`, ...lines].join('\n');
}

/** 발주 라인 카드의 한 줄 — 그 품목이 나온 가장 최근 검수만 본다(검수마다 그때 남은 수량 기준이라 더하면 부풀려진다). inspections 는 최신 먼저다 */
export function lineDiscrepancyText(skuId: string, inspections: PurchaseOrderInspectionDto[]): string | null {
  const latest = inspections.find((inspection) => inspection.discrepancies.some((d) => d.skuId === skuId));
  if (!latest) return null;

  const totals = new Map<InspectionReason, number>();
  for (const d of latest.discrepancies)
    if (d.skuId === skuId) totals.set(d.reason, (totals.get(d.reason) ?? 0) + d.quantity);

  return [...totals]
    .map(([reason, qty]) => `${SHORT_WORDS[reason]} ${qty}${reason === 'extra' ? ' (발주 외 입고)' : ''}`)
    .join(' · ');
}
