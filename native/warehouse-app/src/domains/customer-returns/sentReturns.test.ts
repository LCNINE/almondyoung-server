import { beforeEach, describe, expect, it } from 'vitest';
import { item, view } from './fixtures';
import {
  afterSentArrival,
  readAgain,
  sentReturns,
  settleSent,
  type SentReturn,
  type SubmitStep,
} from './sentReturns';
import {
  fillTally,
  markCurrent,
  selectItem,
  startTally,
  type Mark,
  type Tally,
} from './tally';
import type { ReturnView } from './types';

const of = (arrivedQty: number, missing = false) =>
  view([item({ id: 'a', expectedQty: 3, arrivedQty })], {
    status: 'arrived',
    csResolution: missing ? { missing: {} } : null,
  });

const mark = (v: ReturnView, tally: Tally, to: Mark) => {
  const next = markCurrent(v, selectItem(tally, 'a'), 'good', to);
  if (!next) throw new Error('mark');

  return next;
};

const opened = of(0);
const tally = mark(
  opened,
  mark(opened, fillTally(opened, startTally(opened)), 'rejected'),
  'held'
);
const command: SubmitStep = {
  stage: 'arrival',
  body: { warehouseId: 'w-1', items: [], idempotencyKey: 'k-1' },
  then: 'inspect',
  tally,
  onArrived: () => {},
};
const sent: SentReturn = {
  view: opened,
  tally,
  command,
  idempotencyKey: 'k-1',
};

beforeEach(() => sentReturns.clear());

describe('다시 읽기', () => {
  it('도착 수량이 그대로면 센 것과 보낸 것을 그대로 둔다', () => {
    const latest = of(0);

    expect(readAgain(sent, latest)).toEqual({
      sent: { ...sent, view: latest },
      changed: false,
    });
  });

  it('바뀌었으면 보낸 것과 센 것을 버리고 새 키를 쓰되 표시는 따로 둔다', () => {
    const { sent: again, changed } = readAgain(sent, of(1));

    expect(changed).toBe(true);
    expect(again.command).toBeNull();
    expect(again.idempotencyKey).not.toBe('k-1');
    expect(again.tally.counts.size).toBe(0);
    expect(again.tally.marks.size).toBe(0);
    expect(again.tally.aside).toEqual(tally.marks);
  });

  it('또 바뀌어도 따로 둔 표시를 잃지 않는다', () => {
    const once = readAgain(sent, of(1)).sent;
    const twice = readAgain(once, of(3)).sent;

    expect(twice.tally.marks.get('a')).toEqual({ rejected: 1, held: 1 });
    expect(twice.tally.aside).toBeUndefined();
  });

  it('미도착으로 닫혀 덜 왔으면 온 수량까지만, 보류부터 되돌린다', () => {
    const { sent: again } = readAgain(sent, of(1, true));

    expect(again.tally.marks.get('a')).toEqual({ rejected: 0, held: 1 });
  });
});

describe('보낸 뒤', () => {
  it('덜 온 도착은 표시가 없으면 잊고, 따로 둔 표시가 있으면 남긴다', () => {
    const arrived = of(1);

    expect(afterSentArrival(arrived, startTally(arrived), null)).toBeNull();

    const kept = { ...startTally(arrived), aside: tally.marks };
    expect(afterSentArrival(arrived, kept, null)).toMatchObject({
      view: arrived,
      tally: kept,
      command: null,
    });
  });

  it('이미 버린 요청의 늦은 결과는 반영하지 않는다', () => {
    const again = readAgain(sent, of(1)).sent;
    sentReturns.set('r1', again);
    settleSent('r1', command, () => null);

    expect(sentReturns.get('r1')).toBe(again);
  });
});
