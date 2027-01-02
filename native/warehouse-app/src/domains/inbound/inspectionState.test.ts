import { describe, expect, it } from 'vitest';
import {
  finishAction,
  inspectionRequestLines,
  lineStatus,
  reasonsComplete,
  REASON_CHOICES,
  summarizeInspection,
  type InspectionLine,
} from './inspectionState';

const LINES: InspectionLine[] = [
  { skuId: 'a', expected: 10 },
  { skuId: 'b', expected: 5 },
  { skuId: 'c', expected: 3 },
];

describe('lineStatus', () => {
  it('세기 전, 맞음, 부족, 초과를 가른다', () => {
    expect(lineStatus(10, undefined)).toEqual({
      kind: 'pending',
      text: '확인 전',
    });
    expect(lineStatus(10, 10)).toEqual({ kind: 'match', text: '맞음' });
    expect(lineStatus(10, 7)).toEqual({ kind: 'short', text: '3개 부족' });
    expect(lineStatus(10, 13)).toEqual({ kind: 'over', text: '3개 초과' });
  });
});

describe('summarizeInspection', () => {
  it('남은 수량은 예정을 넘는 분을 세지 않고, 확인한 품목은 아래로 보낸다', () => {
    const summary = summarizeInspection(LINES, { a: 13, c: 1 });

    expect(summary.expectedTotal).toBe(18);
    expect(summary.confirmedTotal).toBe(11);
    expect(summary.remaining).toBe(7);
    expect(summary.seenKinds).toBe(2);
    expect(summary.order).toEqual(['b', 'a', 'c']);
    expect(summary.diffSkuIds).toEqual(['a', 'b', 'c']);
    expect(summary.countedTotal).toBe(14);
    expect(summary.shortTotal).toBe(7);
    expect(summary.overTotal).toBe(3);
  });
});

describe('finishAction', () => {
  it('미확인이 있으면 그래도 끝내기, 다른 수량이 있으면 차이 확인, 모두 맞으면 검수 완료', () => {
    expect(finishAction(summarizeInspection(LINES, { a: 10 }))).toEqual({
      kind: 'diff',
      label: '확인 안 한 상품 2종 · 그래도 끝내기',
      primary: false,
    });
    expect(
      finishAction(summarizeInspection(LINES, { a: 10, b: 4, c: 3 }))
    ).toEqual({
      kind: 'diff',
      label: '다른 수량 1종 확인하기',
      primary: true,
    });
    expect(
      finishAction(summarizeInspection(LINES, { a: 10, b: 5, c: 3 }))
    ).toEqual({
      kind: 'complete',
      label: '검수 완료',
      primary: true,
    });
  });
});

describe('사유', () => {
  it('부족과 초과는 고를 수 있는 사유가 다르다', () => {
    expect(REASON_CHOICES.short.map((choice) => choice.label)).toEqual([
      '덜 왔어요',
      '파손',
      '나중에 와요',
    ]);
    expect(REASON_CHOICES.over.map((choice) => choice.label)).toEqual([
      '더 왔어요',
      '다른 상품',
    ]);
  });

  it('차이 난 품목마다 그 방향의 사유를 골라야 끝난다', () => {
    const counts = { a: 12, b: 4, c: 3 };

    expect(reasonsComplete(LINES, counts, { a: 'extra' })).toBe(false);
    expect(reasonsComplete(LINES, counts, { a: 'extra', b: 'extra' })).toBe(
      false
    );
    expect(reasonsComplete(LINES, counts, { a: 'extra', b: 'damaged' })).toBe(
      true
    );
  });
});

describe('inspectionRequestLines', () => {
  it('세지 않은 품목은 0개로, 사유는 차이 난 품목에만 싣는다', () => {
    expect(
      inspectionRequestLines(
        LINES,
        { a: 10, b: 6 },
        { a: 'later', b: 'extra', c: 'not_arrived' }
      )
    ).toEqual([
      { skuId: 'a', countedQty: 10 },
      { skuId: 'b', countedQty: 6, reason: 'extra' },
      { skuId: 'c', countedQty: 0, reason: 'not_arrived' },
    ]);
  });
});
