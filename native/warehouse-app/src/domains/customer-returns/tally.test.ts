import { describe, expect, it } from 'vitest';
import { item, view } from './fixtures';
import {
  afterArrival,
  arrivalBody,
  inspectionBody,
  isComplete,
  markCurrent,
  scanTally,
  selectItem,
  setTypedCount,
  startTally,
  tallyRows,
  tallyTotals,
  undoLast,
  type Tally,
} from './tally';
import type { ReturnView } from './types';

function scan(v: ReturnView, t: Tally, code: string): Tally {
  const result = scanTally(v, t, code);
  if (result.kind === 'unknown') throw new Error('unknown');

  return result.tally;
}

function row(v: ReturnView, t: Tally, id: string) {
  const found = tallyRows(v, t).find((r) => r.item.id === id);
  if (!found) throw new Error(id);

  return found;
}

const silk = item({ id: 'a', barcodes: ['111'], expectedQty: 2 });
const brown = item({ id: 'b', barcodes: ['222'], expectedQty: 1 });
const two = view([silk, brown]);

describe('찍기', () => {
  it('찍으면 그 항목을 양품으로 하나 세고 방금 찍은 상품이 된다', () => {
    const t = scan(two, startTally(two), '111');

    expect(row(two, t, 'a')).toMatchObject({
      counted: 1,
      good: 1,
      expected: 2,
    });
    expect(t.current).toBe('a');
    expect(tallyTotals(two, t)).toMatchObject({ counted: 1, expected: 3 });
  });

  it('없는 상품은 unknown', () => {
    expect(scanTally(two, startTally(two), '999').kind).toBe('unknown');
  });

  it('같은 바코드 항목이 둘이면 남은 수가 있는 항목부터 채운다', () => {
    const v = view([
      item({ id: 'x', barcodes: ['7'], expectedQty: 1 }),
      item({ id: 'y', barcodes: ['7'], expectedQty: 1 }),
    ]);
    let t = scan(v, startTally(v), '7');
    t = scan(v, t, '7');

    expect(row(v, t, 'x').counted).toBe(1);
    expect(row(v, t, 'y').counted).toBe(1);
    expect(t.current).toBe('y');
  });

  it('남은 수가 없는 상품을 찍으면 세지 않고 고르기만 한다', () => {
    let t = scan(two, startTally(two), '222');
    const result = scanTally(two, t, '222');

    expect(result.kind).toBe('selected');
    t = result.kind === 'unknown' ? t : result.tally;
    expect(row(two, t, 'b').counted).toBe(1);
  });

  it('미도착으로 닫힌 반품은 남은 수가 있어도 세지 않는다', () => {
    const v = view(
      [item({ id: 'a', barcodes: ['111'], expectedQty: 2, arrivedQty: 1 })],
      {
        status: 'arrived',
        csResolution: { missing: { memo: 'x' } },
      }
    );
    const result = scanTally(v, startTally(v), '111');

    expect(result.kind).toBe('selected');
    expect(
      arrivalBody(result.kind === 'unknown' ? startTally(v) : result.tally)
    ).toEqual([]);
  });

  it('첫 스캔을 넘기면 그 상품을 센 채로 시작한다', () => {
    const t = startTally(two, '111');

    expect(row(two, t, 'a').counted).toBe(1);
    expect(t.current).toBe('a');
  });
});

describe('이미 도착한 수', () => {
  const partial = view(
    [item({ id: 'a', barcodes: ['111'], expectedQty: 3, arrivedQty: 2 })],
    {
      status: 'arrived',
    }
  );

  it('찍은 수에 양품으로 채워 연다', () => {
    expect(row(partial, startTally(partial), 'a')).toMatchObject({
      counted: 2,
      good: 2,
    });
  });

  it('찍으면 새로 온 것으로 센다', () => {
    const t = scan(partial, startTally(partial), '111');

    expect(row(partial, t, 'a').counted).toBe(3);
    expect(arrivalBody(t)).toEqual([
      { customerReturnItemId: 'a', quantity: 1 },
    ]);
  });

  it('줄을 골라 이미 도착한 것을 불량으로 바꿀 수 있다', () => {
    const t = markCurrent(
      partial,
      selectItem(startTally(partial), 'a'),
      'good',
      'rejected'
    );

    expect(t && row(partial, t, 'a')).toMatchObject({
      counted: 2,
      good: 1,
      rejected: 1,
    });
  });
});

describe('불량·보류로 바꾸기', () => {
  it('방금 찍은 상품 한 개를 불량이나 보류로, 다시 양품으로', () => {
    let t = scan(two, startTally(two), '111');
    t = markCurrent(two, t, 'good', 'held') ?? t;

    expect(row(two, t, 'a')).toMatchObject({ good: 0, held: 1 });

    t = markCurrent(two, t, 'held', 'good') ?? t;
    expect(row(two, t, 'a')).toMatchObject({ good: 1, held: 0 });
  });

  it('옮길 것이 없으면 null', () => {
    expect(markCurrent(two, startTally(two), 'good', 'rejected')).toBeNull();
    expect(
      markCurrent(two, scan(two, startTally(two), '111'), 'rejected', 'good')
    ).toBeNull();
  });
});

describe('되돌리기', () => {
  it('마지막 찍기를 뺀다', () => {
    const t = undoLast(two, scan(two, startTally(two), '111'));

    expect(t && row(two, t, 'a').counted).toBe(0);
  });

  it('마지막이 표시면 그 표시만 되돌린다', () => {
    let t = scan(two, startTally(two), '111');
    t = markCurrent(two, t, 'good', 'rejected') ?? t;
    t = undoLast(two, t) ?? t;

    expect(row(two, t, 'a')).toMatchObject({
      counted: 1,
      good: 1,
      rejected: 0,
    });
  });

  it('첫 개 불량 뒤 둘째를 찍고 되돌리면 불량 하나가 남는다', () => {
    let t = scan(two, startTally(two), '111');
    t = markCurrent(two, t, 'good', 'rejected') ?? t;
    t = scan(two, t, '111');
    t = undoLast(two, t) ?? t;

    expect(row(two, t, 'a')).toMatchObject({
      counted: 1,
      good: 0,
      rejected: 1,
    });
  });

  it('둘 다 찍고 마지막을 불량으로 바꾼 뒤 두 번 되돌리면 불량이 남지 않는다', () => {
    let t = scan(two, startTally(two), '111');
    t = scan(two, t, '111');
    t = markCurrent(two, t, 'good', 'rejected') ?? t;
    t = undoLast(two, t) ?? t;
    t = undoLast(two, t) ?? t;

    expect(row(two, t, 'a')).toMatchObject({
      counted: 1,
      good: 1,
      rejected: 0,
    });
  });

  it('찍기를 빼서 찍은 수가 표시보다 적어지면 그 항목의 표시도 줄인다', () => {
    let t = scan(two, startTally(two), '222');
    t = markCurrent(two, t, 'good', 'held') ?? t;
    t = scan(two, t, '111');
    t = selectItem(t, 'b');
    t = { ...t, history: t.history.filter((h) => h.kind === 'scan') };
    t = undoLast(two, t) ?? t;
    t = undoLast(two, t) ?? t;

    expect(row(two, t, 'b')).toMatchObject({ counted: 0, held: 0 });
  });

  it('되돌릴 것이 없으면 null', () => {
    expect(undoLast(two, startTally(two))).toBeNull();
  });
});

describe('숫자 입력', () => {
  const partial = view(
    [item({ id: 'a', barcodes: ['111'], expectedQty: 5, arrivedQty: 2 })],
    {
      status: 'arrived',
    }
  );

  it('친 값은 찍은 수 누계다', () => {
    const result = setTypedCount(partial, startTally(partial), 'a', 4);

    expect(result.kind).toBe('ok');
    const t = result.kind === 'ok' ? result.tally : startTally(partial);
    expect(row(partial, t, 'a').counted).toBe(4);
    expect(arrivalBody(t)).toEqual([
      { customerReturnItemId: 'a', quantity: 2 },
    ]);
  });

  it('이미 도착보다 적거나 기대보다 많으면 over', () => {
    expect(setTypedCount(partial, startTally(partial), 'a', 1).kind).toBe(
      'over'
    );
    expect(setTypedCount(partial, startTally(partial), 'a', 6).kind).toBe(
      'over'
    );
  });

  it('불량 + 보류보다 적게 칠 수 없다', () => {
    let t = scan(partial, startTally(partial), '111');
    t = markCurrent(partial, t, 'good', 'rejected') ?? t;
    t = markCurrent(partial, t, 'good', 'rejected') ?? t;
    t = markCurrent(partial, t, 'good', 'held') ?? t;

    expect(setTypedCount(partial, t, 'a', 2).kind).toBe('over');
    expect(setTypedCount(partial, t, 'a', 3).kind).toBe('ok');
  });

  it('친 뒤에는 그 항목의 찍기 기록이 되돌리기에 남지 않는다', () => {
    let t = scan(partial, startTally(partial), '111');
    const result = setTypedCount(partial, t, 'a', 2);
    t = result.kind === 'ok' ? result.tally : t;

    expect(undoLast(partial, t)).toBeNull();
  });

  it('표시를 바꿨다 되돌린 뒤 숫자로 줄이고 되돌려도 양품이 음수가 되지 않는다', () => {
    const one = view([item({ id: 'a', barcodes: ['111'], expectedQty: 1 })]);
    let t = scan(one, startTally(one), '111');
    t = markCurrent(one, t, 'good', 'held') ?? t;
    t = markCurrent(one, t, 'held', 'good') ?? t;
    const typed = setTypedCount(one, t, 'a', 0);
    t = typed.kind === 'ok' ? typed.tally : t;

    expect(undoLast(one, t)).toBeNull();
    expect(row(one, t, 'a')).toMatchObject({ counted: 0, good: 0, held: 0 });
  });

  it('같은 바코드 둘을 찍고 되돌리면 두 번째 항목만 뺀다', () => {
    const v = view([
      item({ id: 'x', barcodes: ['7'], expectedQty: 1 }),
      item({ id: 'y', barcodes: ['7'], expectedQty: 1 }),
    ]);
    let t = scan(v, startTally(v), '7');
    t = scan(v, t, '7');
    t = undoLast(v, t) ?? t;

    expect(row(v, t, 'x').counted).toBe(1);
    expect(row(v, t, 'y').counted).toBe(0);
  });

  it('미도착으로 닫힌 반품은 이미 도착보다 많이 칠 수 없다', () => {
    const closed = { ...partial, csResolution: { missing: { memo: 'x' } } };

    expect(setTypedCount(closed, startTally(closed), 'a', 3).kind).toBe('over');
    expect(setTypedCount(closed, startTally(closed), 'a', 2).kind).toBe('ok');
  });
});

describe('보내기 본문', () => {
  it('다 찍어야 완료, 본문은 모든 항목 한 번씩', () => {
    let t = scan(two, startTally(two), '111');

    expect(isComplete(two, t)).toBe(false);

    t = scan(two, t, '111');
    t = markCurrent(two, t, 'good', 'rejected') ?? t;
    t = scan(two, t, '222');
    t = markCurrent(two, t, 'good', 'held') ?? t;

    expect(isComplete(two, t)).toBe(true);
    expect(arrivalBody(t)).toEqual([
      { customerReturnItemId: 'a', quantity: 2 },
      { customerReturnItemId: 'b', quantity: 1 },
    ]);
    expect(inspectionBody(two, t)).toEqual([
      { customerReturnItemId: 'a', accepted: 1, rejected: 1, held: 0 },
      { customerReturnItemId: 'b', accepted: 0, rejected: 0, held: 1 },
    ]);
  });

  it('미도착으로 닫힌 반품은 돌아올 수가 이미 도착이다', () => {
    const closed = view([item({ id: 'a', expectedQty: 3, arrivedQty: 1 })], {
      status: 'arrived',
      csResolution: { missing: { memo: 'x' } },
    });

    expect(row(closed, startTally(closed), 'a')).toMatchObject({
      counted: 1,
      expected: 1,
    });
    expect(tallyTotals(closed, startTally(closed))).toMatchObject({
      counted: 1,
      expected: 1,
    });
  });

  it('미도착으로 닫힌 반품은 늘 완료다', () => {
    const closed = view([item({ id: 'a', expectedQty: 3, arrivedQty: 1 })], {
      status: 'arrived',
      csResolution: { missing: { memo: 'x' } },
    });

    expect(isComplete(closed, startTally(closed))).toBe(true);
    expect(inspectionBody(closed, startTally(closed))).toEqual([
      { customerReturnItemId: 'a', accepted: 1, rejected: 0, held: 0 },
    ]);
  });

  it('도착 응답을 받은 뒤에는 새로 센 수를 비우고 표시는 남긴다', () => {
    let t = scan(two, startTally(two), '111');
    t = scan(two, t, '111');
    t = markCurrent(two, t, 'good', 'rejected') ?? t;
    t = scan(two, t, '222');
    const arrived = view(
      [
        { ...silk, arrivedQty: 2 },
        { ...brown, arrivedQty: 1 },
      ],
      { status: 'arrived' }
    );
    const next = afterArrival(t);

    expect(arrivalBody(next)).toEqual([]);
    expect(inspectionBody(arrived, next)).toEqual([
      { customerReturnItemId: 'a', accepted: 1, rejected: 1, held: 0 },
      { customerReturnItemId: 'b', accepted: 1, rejected: 0, held: 0 },
    ]);
  });
});
