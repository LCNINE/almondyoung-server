import { allocate } from '../stock-allocation/allocate';
import type { AllocationTier, DemandLine } from '../stock-allocation/allocate';
import type { AllocationInput } from '../stock-allocation/allocation-inputs.reader';
import { intBetween, pickAny, randomOf, shuffled } from '../stock-allocation/__support__/seeded-random';
import { previewTierChange, TierChangeFacts, TierChangeRequest } from './tier-change.preview';
import { tierChangeToken } from './tier-change.token';

const WH = 'wh-1';
const NO_FACTS: TierChangeFacts = {
  handedOverItemIds: new Set(),
  inProgressItemIds: new Set(),
  supplierItemIds: new Set(),
};
const facts = (partial: Partial<TierChangeFacts>): TierChangeFacts => ({ ...NO_FACTS, ...partial });

let day = 0;
function line(id: string, item: string, qty: number, over: Partial<DemandLine> = {}): DemandLine {
  day += 1;
  return {
    lineId: id,
    shipmentId: `ship-${id}`,
    fulfillmentOrderItemId: item,
    qty,
    tier: 'normal',
    handedOver: false,
    discoveredAt: new Date(Date.UTC(2026, 10, 1, 0, day)),
    fillOrder: 0,
    ...over,
  };
}
function input(freeQty: number, lines: DemandLine[], skuId = 'sku-1'): AllocationInput {
  return { warehouseId: WH, skuId, onHand: freeQty, pinnedQty: 0, freeQty, lines, strays: [] };
}
/** 저장된 배정을 함수 결과로 둔다 — 어긋남이 없는 상태 */
const settled = (inputs: AllocationInput[]): Map<string, number> =>
  new Map(inputs.flatMap((i) => [...allocate(i.freeQty, i.lines)]));
const boxesOf = (inputs: AllocationInput[]) => {
  const boxes = new Map<string, Array<{ lineId: string; qty: number }>>();
  for (const l of inputs.flatMap((i) => i.lines)) {
    boxes.set(l.shipmentId, [...(boxes.get(l.shipmentId) ?? []), { lineId: l.lineId, qty: l.qty }]);
  }
  return boxes;
};
const req = (item: string, tier: AllocationTier): TierChangeRequest => ({ fulfillmentOrderItemId: item, tier });

describe('previewTierChange', () => {
  it('우선으로 올리면 그 줄이 얻고 뒤로 밀린 줄이 잃는다', () => {
    const a = line('A', 'item-A', 3);
    const b = line('B', 'item-B', 4);
    const inputs = [input(5, [a, b])];

    const preview = previewTierChange(inputs, settled(inputs), boxesOf(inputs), [req('item-B', 'priority')], NO_FACTS);

    expect(preview.boxes).toEqual([
      {
        shipmentId: 'ship-A',
        role: 'other',
        lines: [{ lineId: 'A', shipmentId: 'ship-A', skuId: 'sku-1', warehouseId: WH, fromQty: 3, toQty: 1 }],
        readyBefore: true,
        readyAfter: false,
      },
      {
        shipmentId: 'ship-B',
        role: 'target',
        lines: [{ lineId: 'B', shipmentId: 'ship-B', skuId: 'sku-1', warehouseId: WH, fromQty: 2, toQty: 4 }],
        readyBefore: false,
        readyAfter: true,
      },
    ]);
    expect(preview.unaffected).toEqual([]);
    expect(preview.rejected).toEqual([]);
  });

  it('보류로 내리면 쥔 재고를 놓고 기다리던 줄이 받는다', () => {
    const a = line('A', 'item-A', 3);
    const b = line('B', 'item-B', 4);
    const inputs = [input(5, [a, b])];

    const preview = previewTierChange(inputs, settled(inputs), boxesOf(inputs), [req('item-A', 'hold')], NO_FACTS);

    expect(preview.boxes.map((box) => [box.shipmentId, box.role, box.readyBefore, box.readyAfter])).toEqual([
      ['ship-A', 'target', true, false],
      ['ship-B', 'other', false, true],
    ]);
    expect(preview.boxes[0].lines[0]).toMatchObject({ fromQty: 3, toQty: 0 });
    expect(preview.boxes[1].lines[0]).toMatchObject({ fromQty: 2, toQty: 4 });
  });

  it('아무 줄도 안 바뀌면 boxes 가 비어 있다', () => {
    const inputs = [input(100, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];

    const preview = previewTierChange(inputs, settled(inputs), boxesOf(inputs), [req('item-B', 'priority')], NO_FACTS);

    expect(preview.boxes).toEqual([]);
  });

  it('순위가 이미 그 값인 요청은 아무것도 바꾸지 않는다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];

    const preview = previewTierChange(inputs, settled(inputs), boxesOf(inputs), [req('item-A', 'normal')], NO_FACTS);

    expect(preview.boxes).toEqual([]);
  });

  it('저장된 배정이 함수 결과와 어긋나 있던 줄은 순위와 상관없이 미리보기에 나온다', () => {
    const inputs = [input(10, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];
    const stored = new Map([
      ['A', 3],
      ['B', 1],
    ]);

    const preview = previewTierChange(inputs, stored, boxesOf(inputs), [req('item-A', 'normal')], NO_FACTS);

    expect(preview.boxes).toHaveLength(1);
    expect(preview.boxes[0].lines).toEqual([
      { lineId: 'B', shipmentId: 'ship-B', skuId: 'sku-1', warehouseId: WH, fromQty: 1, toQty: 4 },
    ]);
    expect(preview.boxes[0].role).toBe('other');
  });

  it('작업 중인 항목은 unaffected: in_progress 다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3)])];

    const preview = previewTierChange(
      inputs,
      settled(inputs),
      boxesOf(inputs),
      [req('item-W', 'priority')],
      facts({ inProgressItemIds: new Set(['item-W']) }),
    );

    expect(preview.unaffected).toEqual([{ fulfillmentOrderItemId: 'item-W', reason: 'in_progress' }]);
    expect(preview.rejected).toEqual([]);
    expect(preview.boxes).toEqual([]);
  });

  it('줄이 어디에도 없는 항목은 unaffected: no_draft_line 이다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3)])];

    const preview = previewTierChange(inputs, settled(inputs), boxesOf(inputs), [req('item-X', 'low')], NO_FACTS);

    expect(preview.unaffected).toEqual([{ fulfillmentOrderItemId: 'item-X', reason: 'no_draft_line' }]);
  });

  it('한 항목이 draft 줄과 작업 중 줄을 둘 다 가지면 draft 줄은 boxes 에, 항목은 unaffected: in_progress 에도 나온다', () => {
    const a = line('A', 'item-A', 3);
    const b = line('B', 'item-B', 4);
    const inputs = [input(5, [a, b])];

    const preview = previewTierChange(
      inputs,
      settled(inputs),
      boxesOf(inputs),
      [req('item-B', 'priority')],
      facts({ inProgressItemIds: new Set(['item-B']) }),
    );

    expect(preview.unaffected).toEqual([{ fulfillmentOrderItemId: 'item-B', reason: 'in_progress' }]);
    expect(preview.boxes.map((box) => box.shipmentId)).toEqual(['ship-A', 'ship-B']);
  });

  it('셀메이트에 넘긴 주문의 항목은 rejected: handed_over 다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3, { handedOver: true })])];

    const viaFacts = previewTierChange(
      inputs,
      settled(inputs),
      boxesOf(inputs),
      [req('item-A', 'hold'), req('item-Z', 'hold')],
      facts({ handedOverItemIds: new Set(['item-Z']) }),
    );

    expect(viaFacts.rejected).toEqual([
      { fulfillmentOrderItemId: 'item-A', reason: 'handed_over' },
      { fulfillmentOrderItemId: 'item-Z', reason: 'handed_over' },
    ]);
    expect(viaFacts.unaffected).toEqual([]);
    expect(viaFacts.boxes).toEqual([]);
  });

  it('입점사 직배 상자의 항목은 rejected: supplier_box 다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3)])];

    const preview = previewTierChange(
      inputs,
      settled(inputs),
      boxesOf(inputs),
      [req('item-S', 'priority')],
      facts({ supplierItemIds: new Set(['item-S']) }),
    );

    expect(preview.rejected).toEqual([{ fulfillmentOrderItemId: 'item-S', reason: 'supplier_box' }]);
  });

  it('상자의 다른 SKU 줄이 모자라면 이 SKU 를 다 받아도 readyAfter 는 false 다', () => {
    const a1 = line('A1', 'item-A', 3, { shipmentId: 'ship-A' });
    const b = line('B', 'item-B', 3);
    const inputs = [input(3, [a1, b])];
    const stored = new Map([
      ['A1', 3],
      ['B', 0],
      ['A2', 1],
    ]);
    const boxLines = new Map([
      [
        'ship-A',
        [
          { lineId: 'A1', qty: 3 },
          { lineId: 'A2', qty: 2 },
        ],
      ],
      ['ship-B', [{ lineId: 'B', qty: 3 }]],
    ]);

    const preview = previewTierChange(inputs, stored, boxLines, [req('item-B', 'priority')], NO_FACTS);
    const boxB = preview.boxes.find((box) => box.shipmentId === 'ship-B');
    const boxA = preview.boxes.find((box) => box.shipmentId === 'ship-A');

    expect(boxB).toMatchObject({ readyBefore: false, readyAfter: true });
    expect(boxA).toMatchObject({ readyBefore: false, readyAfter: false });
  });

  it('같은 항목을 두 번 요청하면 던진다 — 부르는 쪽이 항목별로 하나로 정규화한다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];

    expect(() =>
      previewTierChange(
        inputs,
        settled(inputs),
        boxesOf(inputs),
        [req('item-B', 'priority'), req('item-B', 'low')],
        NO_FACTS,
      ),
    ).toThrow('twice');
  });

  it('배정이 바뀌는 상자의 boxLines 가 없으면 «전량»으로 치지 않고 던진다', () => {
    const inputs = [input(5, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];
    const onlyB = new Map([['ship-B', [{ lineId: 'B', qty: 4 }]]]);

    expect(() => previewTierChange(inputs, settled(inputs), onlyB, [req('item-B', 'priority')], NO_FACTS)).toThrow(
      'ship-A',
    );
  });

  it('거절된 항목의 줄이 든 상자는 배정이 바뀌어도 target 이 아니다', () => {
    // A 는 넘긴 주문의 줄이라 거절된다. 저장된 배정이 함수와 어긋나 있어 A 의 상자는 바뀐다
    const inputs = [input(5, [line('A', 'item-A', 3, { handedOver: true }), line('B', 'item-B', 2)])];
    const stored = new Map([
      ['A', 1],
      ['B', 2],
    ]);

    const preview = previewTierChange(inputs, stored, boxesOf(inputs), [req('item-A', 'hold')], NO_FACTS);

    expect(preview.rejected).toEqual([{ fulfillmentOrderItemId: 'item-A', reason: 'handed_over' }]);
    expect(preview.boxes.map((box) => [box.shipmentId, box.role])).toEqual([['ship-A', 'other']]);
  });

  it('한 주문의 SKU 둘이 서로 다른 키에 있을 때 둘 다 계산한다', () => {
    const a1 = line('A1', 'item-A', 2, { shipmentId: 'ship-A' });
    const a2 = line('A2', 'item-A', 2, { shipmentId: 'ship-A' });
    const b1 = line('B1', 'item-B', 2, { shipmentId: 'ship-B' });
    const b2 = line('B2', 'item-B', 2, { shipmentId: 'ship-B' });
    // A 가 먼저 발견돼 둘 다 이긴다 — B 를 우선으로 올리면 두 키에서 함께 뒤집힌다
    const inputs = [input(2, [a1, b1], 'sku-1'), input(2, [a2, b2], 'sku-2')];
    const stored = settled(inputs);

    const preview = previewTierChange(inputs, stored, boxesOf(inputs), [req('item-B', 'priority')], NO_FACTS);

    expect(preview.boxes.flatMap((box) => box.lines.map((l) => [l.lineId, l.fromQty, l.toQty]))).toEqual([
      ['A1', 2, 0],
      ['A2', 2, 0],
      ['B1', 0, 2],
      ['B2', 0, 2],
    ]);
    expect(preview.boxes.map((box) => [box.shipmentId, box.readyBefore, box.readyAfter])).toEqual([
      ['ship-A', true, false],
      ['ship-B', false, true],
    ]);
  });

  it('나눌 재고가 음수인 키는 던지지 않는다', () => {
    const inputs = [input(-3, [line('A', 'item-A', 3)])];

    expect(() =>
      previewTierChange(inputs, new Map([['A', 1]]), boxesOf(inputs), [req('item-A', 'priority')], NO_FACTS),
    ).not.toThrow();
  });
});

describe('tierChangeToken', () => {
  const build = (bQty: number) => {
    const inputs = [input(5, [line('A', 'item-A', 3), line('B', 'item-B', bQty)])];
    const requests = [req('item-B', 'priority')];
    return tierChangeToken(requests, previewTierChange(inputs, settled(inputs), boxesOf(inputs), requests, NO_FACTS));
  };

  it('같은 요청·같은 결과면 토큰이 같고, 줄 하나의 수량이 달라지면 토큰이 다르다', () => {
    day = 0;
    const first = build(4);
    day = 0;
    const second = build(4);
    day = 0;
    const third = build(5);

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(third).not.toBe(first);
  });

  it('줄별 from→to 는 같고 상자의 ready 만 다르면 토큰이 다르다', () => {
    // A 상자에는 다른 SKU 줄 X 가 있다 — X 의 지금 배정만 다르게 두면 A 의 readyBefore 만 뒤집힌다
    const inputs = [input(5, [line('A', 'item-A', 3), line('B', 'item-B', 4)])];
    const requests = [req('item-B', 'priority')];
    const boxLines = new Map([
      [
        'ship-A',
        [
          { lineId: 'A', qty: 3 },
          { lineId: 'X', qty: 1 },
        ],
      ],
      ['ship-B', [{ lineId: 'B', qty: 4 }]],
    ]);
    const run = (xQty: number) => {
      const current = settled(inputs);
      current.set('X', xQty);
      const preview = previewTierChange(inputs, current, boxLines, requests, NO_FACTS);
      return { preview, token: tierChangeToken(requests, preview) };
    };

    const short = run(0);
    const full = run(1);

    const effects = (p: typeof short.preview) => p.boxes.flatMap((box) => box.lines);
    expect(effects(full.preview)).toEqual(effects(short.preview));
    expect(short.preview.boxes.find((box) => box.shipmentId === 'ship-A')?.readyBefore).toBe(false);
    expect(full.preview.boxes.find((box) => box.shipmentId === 'ship-A')?.readyBefore).toBe(true);
    expect(full.token).not.toBe(short.token);
  });

  it('입력 순서를 섞어도 결과와 토큰이 같다', () => {
    day = 0;
    const lines = [line('A', 'item-A', 3), line('B', 'item-B', 4), line('C', 'item-C', 2)];
    const keyOne = (ls: DemandLine[]) => input(6, ls);
    const requests = [req('item-C', 'priority'), req('item-A', 'low')];
    const run = (ls: DemandLine[], rs: TierChangeRequest[]) => {
      const inputs = [keyOne(ls)];
      const preview = previewTierChange(inputs, settled([keyOne(lines)]), boxesOf(inputs), rs, NO_FACTS);
      return { preview, token: tierChangeToken(rs, preview) };
    };

    const a = run(lines, requests);
    const b = run([...lines].reverse(), [...requests].reverse());

    expect(b.preview).toEqual(a.preview);
    expect(b.token).toBe(a.token);
  });
});

describe('previewTierChange 성질 — 미리보기는 같은 함수다', () => {
  it('무작위 입력에서 toQty 는 allocate 를 직접 돌린 값이고 나머지 줄은 지금 값 그대로다', () => {
    const tiers: AllocationTier[] = ['priority', 'normal', 'low', 'hold'];
    for (let seed = 1; seed <= 2000; seed += 1) {
      const random = randomOf(seed);
      const keyCount = intBetween(random, 1, 2);
      const inputs: AllocationInput[] = [];
      let n = 0;
      for (let k = 0; k < keyCount; k += 1) {
        const lines: DemandLine[] = [];
        for (let i = intBetween(random, 1, 6); i > 0; i -= 1) {
          n += 1;
          lines.push({
            lineId: `L${String(n).padStart(3, '0')}`,
            shipmentId: `S${intBetween(random, 1, 4)}`,
            fulfillmentOrderItemId: `I${intBetween(random, 1, 5)}`,
            qty: intBetween(random, 1, 5),
            tier: pickAny(tiers, random),
            handedOver: random() < 0.1,
            discoveredAt: new Date(Date.UTC(2026, 10, 1, 0, intBetween(random, 0, 30))),
            fillOrder: intBetween(random, 0, 2),
          });
        }
        inputs.push(input(intBetween(random, -2, 15), lines, `sku-${k}`));
      }
      const all = inputs.flatMap((i) => i.lines);
      const current = new Map(
        all.filter(() => random() < 0.8).map((l) => [l.lineId, intBetween(random, 0, l.qty)] as const),
      );
      const requests = shuffled(
        [...new Set(all.map((l) => l.fulfillmentOrderItemId))].filter(() => random() < 0.4),
        random,
      ).map((item) => req(item, pickAny(tiers, random)));
      const handed = new Set(all.filter((l) => l.handedOver).map((l) => l.fulfillmentOrderItemId));

      // 상자마다 다른 SKU 줄도 하나쯤 — 그 줄의 지금 배정은 current 에만 있다(입력 밖 키)
      const boxLines = boxesOf(inputs);
      for (const [shipmentId, lines] of boxLines) {
        if (random() < 0.5) continue;
        n += 1;
        const other = { lineId: `X${String(n).padStart(3, '0')}`, qty: intBetween(random, 1, 3) };
        lines.push(other);
        if (random() < 0.7) current.set(other.lineId, intBetween(random, 0, other.qty));
        boxLines.set(shipmentId, lines);
      }

      const preview = previewTierChange(inputs, current, boxLines, requests, NO_FACTS);

      const rejected = new Set(preview.rejected.map((r) => r.fulfillmentOrderItemId));
      const tierOf = new Map(
        requests.filter((r) => !rejected.has(r.fulfillmentOrderItemId)).map((r) => [r.fulfillmentOrderItemId, r.tier]),
      );
      const expected = new Map<string, number>();
      for (const i of inputs) {
        const virtual = i.lines.map((l) => ({ ...l, tier: tierOf.get(l.fulfillmentOrderItemId) ?? l.tier }));
        for (const [id, qty] of allocate(i.freeQty, virtual)) expected.set(id, qty);
      }
      const inBoxes = new Map(preview.boxes.flatMap((box) => box.lines).map((l) => [l.lineId, l] as const));
      const ctx = `seed=${seed}`;

      expect([...rejected].sort()).toEqual(
        [...new Set(requests.map((r) => r.fulfillmentOrderItemId))].filter((x) => handed.has(x)).sort(),
      );
      for (const [lineId, effect] of inBoxes) {
        expect({ ctx, lineId, to: effect.toQty }).toEqual({ ctx, lineId, to: expected.get(lineId) });
        expect({ ctx, lineId, from: effect.fromQty }).toEqual({ ctx, lineId, from: current.get(lineId) ?? 0 });
      }
      // «다 받았나» — 그 상자의 모든 줄이 (바뀐 줄은 toQty, 나머지는 지금 배정) ≥ 필요 수량인가
      for (const box of preview.boxes) {
        const lines = boxLines.get(box.shipmentId) ?? [];
        const now = (id: string) => current.get(id) ?? 0;
        const after = (id: string) => expected.get(id) ?? now(id);
        expect({ ctx, box: box.shipmentId, before: box.readyBefore, after: box.readyAfter }).toEqual({
          ctx,
          box: box.shipmentId,
          before: lines.every((l) => now(l.lineId) >= l.qty),
          after: lines.every((l) => after(l.lineId) >= l.qty),
        });
      }
      for (const l of all) {
        if (inBoxes.has(l.lineId)) continue;
        expect({ ctx, lineId: l.lineId, v: expected.get(l.lineId) }).toEqual({
          ctx,
          lineId: l.lineId,
          v: current.get(l.lineId) ?? 0,
        });
      }

      const none = previewTierChange(inputs, current, boxLines, [], NO_FACTS);
      const drifted = all
        .filter(
          (l) =>
            (current.get(l.lineId) ?? 0) !==
            allocate(
              inputs.find((i) => i.lines.includes(l))!.freeQty,
              inputs.find((i) => i.lines.includes(l))!.lines,
            ).get(l.lineId),
        )
        .map((l) => l.lineId)
        .sort();
      expect({ ctx, ids: none.boxes.flatMap((box) => box.lines.map((l) => l.lineId)).sort() }).toEqual({
        ctx,
        ids: drifted,
      });
    }
  });
});
