import { allocate, AllocationTier, DemandLine } from './allocate';

/**
 * `allocate` 가 «언제나» 지켜야 하는 성질 — 사례가 아니라 규칙으로 못 박는다 (설계 §2).
 *
 * 씨앗이 고정된 난수로 입력을 수천 개 만들어 성질마다 확인한다(매번 같은 입력이라 결과가 흔들리지 않는다).
 * 값의 범위를 일부러 좁게 잡는다 — 같은 순위·같은 시각·같은 항목이 자주 겹쳐야 동률 규칙이 시험된다.
 * 성질이 깨지면 실패 메시지의 씨앗으로 그 입력을 다시 만들 수 있다.
 *
 * 순서의 정의는 이 파일에 따로 적는다(`comesBefore`) — 구현의 비교 함수를 가져다 쓰면 구현으로 구현을 검사하게 된다.
 */
const RUNS = 3000;

/** mulberry32 — 씨앗 하나로 같은 수열을 낸다. */
function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIERS: AllocationTier[] = ['priority', 'normal', 'low', 'hold'];
const DAYS = ['2026-01-01', '2026-01-02', '2026-01-03'];

interface Case {
  seed: number;
  freeQty: number;
  lines: DemandLine[];
}

function caseOf(seed: number): Case {
  const random = randomOf(seed);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const lines: DemandLine[] = Array.from({ length: int(0, 8) }, (_, index) => ({
    lineId: `line-${index}`,
    shipmentId: `box-${int(0, 3)}`,
    fulfillmentOrderItemId: `item-${int(0, 2)}`,
    qty: int(1, 5),
    tier: TIERS[int(0, 3)],
    handedOver: random() < 0.15,
    discoveredAt: new Date(`${DAYS[int(0, 2)]}T00:00:00Z`),
    fillOrder: int(0, 2),
  }));
  return { seed, freeQty: int(-2, 20), lines };
}

function forEachCase(check: (testCase: Case) => void): void {
  for (let seed = 1; seed <= RUNS; seed += 1) check(caseOf(seed));
}

/** 재고를 받을 자격이 있는 줄 — 보류가 아니거나, 셀메이트에 넘긴 주문의 줄. */
const receives = (line: DemandLine) => line.handedOver || line.tier !== 'hold';

/** 설계 §2 의 순서를 그대로 적은 것: 넘긴 줄 → 순위 → 발견 시각 → 항목 → 줄 순서 → 줄 id. */
function orderKey(line: DemandLine): Array<number | string> {
  const tierRank = line.handedOver ? 0 : { priority: 1, normal: 2, low: 3, hold: 4 }[line.tier];
  return [tierRank, line.discoveredAt.getTime(), line.fulfillmentOrderItemId, line.fillOrder, line.lineId];
}

function comesBefore(a: DemandLine, b: DemandLine): boolean {
  const keyA = orderKey(a);
  const keyB = orderKey(b);
  for (let index = 0; index < keyA.length; index += 1) {
    if (keyA[index] !== keyB[index]) return keyA[index] < keyB[index];
  }
  return false;
}

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);
const at = (result: Map<string, number>, line: DemandLine) => result.get(line.lineId) ?? Number.NaN;
const describeCase = ({ seed, freeQty, lines }: Case) => `seed=${seed} free=${freeQty} lines=${JSON.stringify(lines)}`;

describe('allocate — 언제나 성립하는 성질', () => {
  it('만든 입력에 동률과 부족이 충분히 섞여 있다(성질이 빈 입력으로 통과하지 않는다)', () => {
    let shortages = 0;
    let ties = 0;
    forEachCase(({ freeQty, lines }) => {
      if (sum(lines.filter(receives).map((line) => line.qty)) > Math.max(0, freeQty)) shortages += 1;
      const keys = lines.map((line) => orderKey(line).slice(0, 2).join('|'));
      if (new Set(keys).size < keys.length) ties += 1;
    });

    expect(shortages).toBeGreaterThan(RUNS * 0.3);
    expect(ties).toBeGreaterThan(RUNS * 0.3);
  });

  it('모든 줄이 결과에 있고, 0 이상 줄 수량 이하의 정수를 받는다', () => {
    forEachCase((testCase) => {
      const result = allocate(testCase.freeQty, testCase.lines);

      expect(result.size).toBe(testCase.lines.length);
      for (const line of testCase.lines) {
        const qty = at(result, line);
        if (!Number.isInteger(qty) || qty < 0 || qty > line.qty) {
          throw new Error(`줄 ${line.lineId} 가 ${qty} 를 받았다 — ${describeCase(testCase)}`);
        }
      }
    });
  });

  it('보류 줄은 재고가 남아도 0 이다(셀메이트에 넘긴 줄은 예외)', () => {
    forEachCase((testCase) => {
      const result = allocate(testCase.freeQty, testCase.lines);

      for (const line of testCase.lines.filter((candidate) => !receives(candidate))) {
        if (at(result, line) !== 0) throw new Error(`보류 줄 ${line.lineId} 가 받았다 — ${describeCase(testCase)}`);
      }
    });
  });

  it('재고를 남기고 굶는 줄이 없다 — 배정 합은 min(나눌 재고, 받을 줄의 수요 합)이다', () => {
    forEachCase((testCase) => {
      const result = allocate(testCase.freeQty, testCase.lines);
      const demand = sum(testCase.lines.filter(receives).map((line) => line.qty));

      if (sum(result.values()) !== Math.min(Math.max(0, testCase.freeQty), demand)) {
        throw new Error(`배정 합 ${sum(result.values())} — ${describeCase(testCase)}`);
      }
    });
  });

  it('순서를 건너뛰지 않는다 — 덜 받은 줄이 있으면 그 뒤의 줄은 아무것도 못 받는다', () => {
    forEachCase((testCase) => {
      const result = allocate(testCase.freeQty, testCase.lines);
      const receiving = testCase.lines.filter(receives);

      for (const short of receiving.filter((line) => at(result, line) < line.qty)) {
        for (const later of receiving.filter((line) => comesBefore(short, line))) {
          if (at(result, later) !== 0) {
            throw new Error(
              `${short.lineId} 가 덜 받았는데 뒤의 ${later.lineId} 가 받았다 — ${describeCase(testCase)}`,
            );
          }
        }
      }
    });
  });

  it('입력 순서를 섞어도 결과가 같다', () => {
    forEachCase((testCase) => {
      const random = randomOf(testCase.seed + 7919);
      const shuffled = [...testCase.lines].sort(() => random() - 0.5);

      expect(Object.fromEntries(allocate(testCase.freeQty, shuffled))).toEqual(
        Object.fromEntries(allocate(testCase.freeQty, testCase.lines)),
      );
    });
  });

  it('재고가 늘면 어떤 줄의 배정도 줄지 않는다', () => {
    forEachCase((testCase) => {
      const before = allocate(testCase.freeQty, testCase.lines);
      const after = allocate(testCase.freeQty + 1, testCase.lines);

      for (const line of testCase.lines) {
        if (at(after, line) < at(before, line)) {
          throw new Error(`재고 +1 에 ${line.lineId} 가 줄었다 — ${describeCase(testCase)}`);
        }
      }
    });
  });

  // 같은 쌍을 거꾸로 읽으면 «순위를 내리면 그 줄의 배정은 늘지 않는다»다.
  it('한 줄의 순위를 올리면 그 줄의 배정은 줄지 않는다', () => {
    const upgraded: Record<AllocationTier, AllocationTier> = {
      hold: 'low',
      low: 'normal',
      normal: 'priority',
      priority: 'priority',
    };
    forEachCase((testCase) => {
      const before = allocate(testCase.freeQty, testCase.lines);

      for (const target of testCase.lines) {
        const raised = testCase.lines.map((line) =>
          line.lineId === target.lineId ? { ...line, tier: upgraded[line.tier] } : line,
        );
        const after = allocate(testCase.freeQty, raised);
        if (at(after, target) < at(before, target)) {
          throw new Error(`순위를 올렸는데 ${target.lineId} 가 줄었다 — ${describeCase(testCase)}`);
        }
      }
    });
  });

  it('한 줄의 순위를 바꿔도 다른 줄들 사이의 순서는 그대로다 — 그 줄보다 앞선 줄은 영향을 받지 않는다', () => {
    forEachCase((testCase) => {
      const before = allocate(testCase.freeQty, testCase.lines);

      for (const target of testCase.lines.filter((line) => !line.handedOver && line.tier !== 'hold')) {
        const held = testCase.lines.map((line) =>
          line.lineId === target.lineId ? { ...line, tier: 'hold' as const } : line,
        );
        const after = allocate(testCase.freeQty, held);
        for (const other of testCase.lines.filter((line) => line.lineId !== target.lineId)) {
          // 한 줄을 보류로 빼면 남은 줄은 같거나 더 받는다. 그 줄보다 앞서 있던 줄은 정확히 같다
          if (at(after, other) < at(before, other)) {
            throw new Error(`${target.lineId} 를 보류했는데 ${other.lineId} 가 줄었다 — ${describeCase(testCase)}`);
          }
          if (receives(other) && comesBefore(other, target) && at(after, other) !== at(before, other)) {
            throw new Error(
              `${target.lineId} 를 보류했는데 앞선 ${other.lineId} 가 바뀌었다 — ${describeCase(testCase)}`,
            );
          }
        }
      }
    });
  });

  it('줄 하나가 사라지면(취소) 남은 줄의 배정은 줄지 않는다', () => {
    forEachCase((testCase) => {
      const before = allocate(testCase.freeQty, testCase.lines);

      for (const removed of testCase.lines) {
        const rest = testCase.lines.filter((line) => line.lineId !== removed.lineId);
        const after = allocate(testCase.freeQty, rest);
        for (const line of rest) {
          if (at(after, line) < at(before, line)) {
            throw new Error(`${removed.lineId} 가 사라졌는데 ${line.lineId} 가 줄었다 — ${describeCase(testCase)}`);
          }
        }
      }
    });
  });

  it('새 주문(같은 순위에서 가장 늦게 발견된 줄)이 들어와도 기존 줄의 배정은 그대로다', () => {
    forEachCase((testCase) => {
      const before = allocate(testCase.freeQty, testCase.lines);
      const newcomer: DemandLine = {
        lineId: 'newcomer',
        shipmentId: 'box-new',
        fulfillmentOrderItemId: 'item-new',
        qty: 3,
        tier: 'normal',
        handedOver: false,
        discoveredAt: new Date('2026-06-01T00:00:00Z'),
        fillOrder: 0,
      };
      const after = allocate(testCase.freeQty, [...testCase.lines, newcomer]);

      // 보통 순위의 새 주문은 넘긴 줄·우선·먼저 온 보통 줄의 것을 가져가지 못한다. 후순위 줄만 내줄 수 있다
      for (const line of testCase.lines.filter((candidate) => candidate.handedOver || candidate.tier !== 'low')) {
        if (at(after, line) !== at(before, line)) {
          throw new Error(`새 주문 때문에 ${line.lineId} 가 바뀌었다 — ${describeCase(testCase)}`);
        }
      }
    });
  });
});
