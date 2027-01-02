export type ShortReason = 'not_arrived' | 'damaged' | 'later';
export type OverReason = 'extra' | 'wrong_item';
export type InspectionReason = ShortReason | OverReason;

export interface InspectionLine {
  skuId: string;
  expected: number;
}

export type Counts = Readonly<Record<string, number>>;
export type Reasons = Readonly<Record<string, InspectionReason>>;

export const REASON_CHOICES = {
  short: [
    { value: 'not_arrived', label: '덜 왔어요' },
    { value: 'damaged', label: '파손' },
    { value: 'later', label: '나중에 와요' },
  ],
  over: [
    { value: 'extra', label: '더 왔어요' },
    { value: 'wrong_item', label: '다른 상품' },
  ],
} as const satisfies Record<
  'short' | 'over',
  readonly { value: InspectionReason; label: string }[]
>;

export function lineStatus(expected: number, counted: number | undefined) {
  if (counted === undefined)
    return { kind: 'pending', text: '확인 전' } as const;
  if (counted === expected) return { kind: 'match', text: '맞음' } as const;
  if (counted < expected)
    return { kind: 'short', text: `${expected - counted}개 부족` } as const;

  return { kind: 'over', text: `${counted - expected}개 초과` } as const;
}

export function summarizeInspection(
  lines: readonly InspectionLine[],
  counts: Counts
) {
  const seen = (line: InspectionLine) => counts[line.skuId] !== undefined;
  const counted = (line: InspectionLine) => counts[line.skuId] ?? 0;
  const sum = (pick: (line: InspectionLine) => number) =>
    lines.reduce((total, line) => total + pick(line), 0);
  const expectedTotal = sum((line) => line.expected);
  const confirmedTotal = sum((line) => Math.min(counted(line), line.expected));

  return {
    expectedTotal,
    confirmedTotal,
    remaining: Math.max(0, expectedTotal - confirmedTotal),
    countedTotal: sum(counted),
    shortTotal: sum((line) => Math.max(0, line.expected - counted(line))),
    overTotal: sum((line) => Math.max(0, counted(line) - line.expected)),
    kinds: lines.length,
    seenKinds: lines.filter(seen).length,
    order: [...lines.filter((line) => !seen(line)), ...lines.filter(seen)].map(
      (line) => line.skuId
    ),
    diffSkuIds: lines
      .filter((line) => counted(line) !== line.expected)
      .map((line) => line.skuId),
  };
}

export type InspectionSummary = ReturnType<typeof summarizeInspection>;

export function finishAction(summary: InspectionSummary) {
  const unseen = summary.kinds - summary.seenKinds;
  if (unseen > 0)
    return {
      kind: 'diff',
      label: `확인 안 한 상품 ${unseen}종 · 그래도 끝내기`,
      primary: false,
    } as const;
  if (summary.diffSkuIds.length > 0) {
    return {
      kind: 'diff',
      label: `다른 수량 ${summary.diffSkuIds.length}종 확인하기`,
      primary: true,
    } as const;
  }

  return { kind: 'complete', label: '검수 완료', primary: true } as const;
}

function reasonFits(
  expected: number,
  counted: number,
  reason: InspectionReason | undefined
) {
  const choices: readonly { value: InspectionReason }[] =
    counted < expected ? REASON_CHOICES.short : REASON_CHOICES.over;

  return choices.some((choice) => choice.value === reason);
}

export function reasonsComplete(
  lines: readonly InspectionLine[],
  counts: Counts,
  reasons: Reasons
) {
  return lines.every((line) => {
    const counted = counts[line.skuId] ?? 0;

    return (
      counted === line.expected ||
      reasonFits(line.expected, counted, reasons[line.skuId])
    );
  });
}

export function inspectionRequestLines(
  lines: readonly InspectionLine[],
  counts: Counts,
  reasons: Reasons
) {
  return lines.map((line) => {
    const countedQty = counts[line.skuId] ?? 0;

    return countedQty === line.expected
      ? { skuId: line.skuId, countedQty }
      : { skuId: line.skuId, countedQty, reason: reasons[line.skuId] };
  });
}
