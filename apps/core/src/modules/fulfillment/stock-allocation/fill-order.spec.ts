import { fillOrderForSplit } from './fill-order';

describe('분할한 줄의 채우는 순서', () => {
  it('기본은 원래 줄이 먼저다 — 새 줄은 그 항목의 맨 뒤에 선다', () => {
    expect(fillOrderForSplit([{ lineId: 'a', fillOrder: 0 }], 'a', false)).toEqual({
      newLineFillOrder: 1,
      shifted: [],
    });
  });

  it('이미 여러 상자에 나뉜 항목이면 새 줄은 가장 뒤 줄보다 뒤다 — 같은 값을 만들지 않는다', () => {
    const lines = [
      { lineId: 'a', fillOrder: 0 },
      { lineId: 'b', fillOrder: 1 },
    ];
    expect(fillOrderForSplit(lines, 'a', false)).toEqual({ newLineFillOrder: 2, shifted: [] });
  });

  it('새 상자가 먼저면 새 줄이 원래 줄의 값을 갖고 원래 줄과 그 뒤 줄이 하나씩 밀린다', () => {
    const lines = [
      { lineId: 'before', fillOrder: 0 },
      { lineId: 'source', fillOrder: 1 },
      { lineId: 'after', fillOrder: 2 },
    ];
    expect(fillOrderForSplit(lines, 'source', true)).toEqual({
      newLineFillOrder: 1,
      shifted: [
        { lineId: 'source', fillOrder: 2 },
        { lineId: 'after', fillOrder: 3 },
      ],
    });
  });

  it('새 상자가 먼저여도 원래 줄보다 앞선 줄은 그대로다', () => {
    const lines = [
      { lineId: 'source', fillOrder: 3 },
      { lineId: 'earlier', fillOrder: 1 },
    ];
    expect(fillOrderForSplit(lines, 'source', true)).toEqual({
      newLineFillOrder: 3,
      shifted: [{ lineId: 'source', fillOrder: 4 }],
    });
  });

  it('원래 줄이 그 항목의 줄이 아니면 던진다', () => {
    expect(() => fillOrderForSplit([{ lineId: 'a', fillOrder: 0 }], 'missing', false)).toThrow(
      'line missing is not a line of the item',
    );
  });
});
