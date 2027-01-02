import { describe, expect, it } from 'vitest';
import type { ExpectedArrivalLine } from './types';
import {
  emptyTally,
  inspectionLines,
  MAX_COUNT,
  poRows,
  poTotals,
  scanSku,
  setCount,
  setReason,
  undoLast,
} from './poTally';

const line = (skuId: string, outstandingQty: number): ExpectedArrivalLine => ({
  skuId,
  skuName: skuId,
  skuCode: skuId.toUpperCase(),
  orderedQty: outstandingQty,
  receivedQty: 0,
  outstandingQty,
  expectedArrival: null,
});

const lines = [line('silk', 10), line('glue', 3)];

describe('poTally', () => {
  it('찍을 때마다 그 줄이 1개씩 늘고 지금 줄이 된다', () => {
    let t = emptyTally();
    for (let i = 0; i < 4; i += 1) t = scanSku(lines, t, 'silk').tally;

    expect(t.counts).toEqual({ silk: 4 });
    expect(t.current).toBe('silk');
    expect(poTotals(lines, t)).toEqual({
      received: 4,
      expected: 13,
      complete: false,
      shortKinds: 2,
    });
  });

  it('발주에 없는 상품은 세지 않는다', () => {
    const result = scanSku(lines, emptyTally(), 'other');

    expect(result.outcome).toBe('not-in-order');
    expect(result.tally).toEqual(emptyTally());
  });

  it('숫자로 새로 쓴 뒤 되돌리기는 음수를 만들지 않는다', () => {
    let t = scanSku(lines, emptyTally(), 'silk').tally;
    t = setCount(lines, t, 'silk', 0);

    expect(t.counts.silk).toBe(0);
    expect(t.history).toEqual([]);
    expect(undoLast(t)).toEqual(t);

    t = scanSku(lines, t, 'glue').tally;
    t = scanSku(lines, t, 'silk').tally;
    t = undoLast(t);

    expect(t.counts).toEqual({ silk: 0, glue: 1 });
    expect(t.current).toBe('silk');
  });

  it('숫자로 새로 쓰면 그 줄의 찍은 기록만 지운다', () => {
    let t = scanSku(lines, emptyTally(), 'silk').tally;
    t = scanSku(lines, t, 'glue').tally;
    t = scanSku(lines, t, 'silk').tally;
    t = setCount(lines, t, 'silk', 7);
    t = undoLast(t);

    expect(t.counts).toEqual({ silk: 7, glue: 0 });
    expect(t.history).toEqual([]);
  });

  it('상한에서 찍으면 세지 않고 되돌리기 기록도 남기지 않는다', () => {
    const full = setCount(lines, emptyTally(), 'silk', MAX_COUNT);
    const result = scanSku(lines, full, 'silk');

    expect(result.outcome).toBe('full');
    expect(result.tally).toEqual(full);
    expect(undoLast(result.tally).counts.silk).toBe(MAX_COUNT);
  });

  it('모든 줄이 맞을 때만 다 받은 것이다', () => {
    expect(poTotals([], emptyTally()).complete).toBe(false);
    let t = setCount(lines, emptyTally(), 'silk', 10);
    t = setCount(lines, t, 'glue', 3);

    expect(poTotals(lines, t).complete).toBe(true);
    expect(poRows(lines, t).map((row) => row.state)).toEqual(['done', 'done']);

    t = setCount(lines, t, 'glue', 5);

    expect(poTotals(lines, t).complete).toBe(false);
    expect(poRows(lines, t)[1]).toMatchObject({ received: 5, state: 'over' });
  });

  it('보낼 줄: 모자라면 고른 사유나 not_arrived, 많으면 extra, 맞으면 사유 없음', () => {
    const three = [...lines, line('pad', 2)];
    let t = setCount(three, emptyTally(), 'silk', 4);
    t = setCount(three, t, 'glue', 3);
    t = setCount(three, t, 'pad', 5);

    expect(inspectionLines(three, t)).toEqual([
      { skuId: 'silk', countedQty: 4, reason: 'not_arrived' },
      { skuId: 'glue', countedQty: 3 },
      { skuId: 'pad', countedQty: 5, reason: 'extra' },
    ]);

    t = setReason(t, 'silk', 'damaged');

    expect(inspectionLines(three, t)[0]).toEqual({
      skuId: 'silk',
      countedQty: 4,
      reason: 'damaged',
    });
    expect(poRows(three, t)[0].reason).toBe('damaged');
  });

  it('한 번도 안 찍은 줄은 0 과 not_arrived 로 싣는다', () => {
    expect(inspectionLines(lines, emptyTally())).toEqual([
      { skuId: 'silk', countedQty: 0, reason: 'not_arrived' },
      { skuId: 'glue', countedQty: 0, reason: 'not_arrived' },
    ]);
  });
});
