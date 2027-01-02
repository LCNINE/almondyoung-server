import { answerModel } from './answer-model';

const count = { name: 'n', label: '고객 수', unit: '명' };
const base = { measures: [count], answer: [0], total: 0, trend: [] };

describe('answerModel', () => {
  it('number: 값마다 이름과 글', () => {
    expect(
      answerModel(
        { shape: 'number' },
        {
          ...base,
          measures: [
            { name: 'gone', label: '끊긴 고객', unit: '명' },
            { name: 'pct', label: '비율', unit: '%' },
          ],
          answer: [320, 24],
        }
      )
    ).toEqual({
      kind: 'number',
      items: [
        { label: '끊긴 고객', text: '320명' },
        { label: '비율', text: '24%' },
      ],
    });
  });

  it('bars: 막대 너비는 첫 값 ÷ 가장 큰 첫 값', () => {
    expect(
      answerModel(
        { shape: 'bars' },
        {
          ...base,
          measures: [count, { name: 'amount', label: '금액', money: true }],
          answer: [
            { bin: 0, label: '100000 미만', values: [10, 500000] },
            { bin: 2, label: '1000000 이상', values: [40, null] },
          ],
        }
      )
    ).toEqual({
      kind: 'bars',
      groups: [
        {
          bin: 0,
          label: '100000 미만',
          ratio: 0.25,
          texts: ['10명', '50만원'],
        },
        { bin: 2, label: '1000000 이상', ratio: 1, texts: ['40명', '–'] },
      ],
    });
  });

  it('bars: 묶음이 하나도 없으면 빈 막대다', () => {
    expect(answerModel({ shape: 'bars' }, { ...base, answer: [] })).toEqual({
      kind: 'bars',
      groups: [],
    });
  });

  it('bars: 첫 값이 전부 0 이거나 음수·빈 값이면 너비는 0 이다', () => {
    const model = answerModel(
      { shape: 'bars' },
      {
        ...base,
        answer: [
          { bin: 'a', label: 'a', values: [0] },
          { bin: 'b', label: 'b', values: [-3] },
          { bin: 'c', label: 'c', values: [null] },
        ],
      }
    );
    expect(model.kind === 'bars' && model.groups.map((g) => g.ratio)).toEqual([
      0, 0, 0,
    ]);
  });

  it('bars 인데 답이 묶음 모양이 아니면 숫자로 그린다', () => {
    expect(answerModel({ shape: 'bars' }, { ...base, answer: [5] })).toEqual({
      kind: 'number',
      items: [{ label: '고객 수', text: '5명' }],
    });
  });

  it('number 인데 답이 묶음 모양이면 막대로 그린다 — 서버는 묶기와 number 를 함께 받는다', () => {
    expect(
      answerModel(
        { shape: 'number' },
        { ...base, answer: [{ bin: 'a', label: 'a', values: [2] }] }
      )
    ).toEqual({
      kind: 'bars',
      groups: [{ bin: 'a', label: 'a', ratio: 1, texts: ['2명'] }],
    });
  });

  it('trend: 기간별 값과 값의 이름, 뜻을 안 적었으면 금액이다', () => {
    const result = { ...base, trend: [['2026-01-01', 7] as [string, number]] };
    expect(
      answerModel({ shape: 'trend', trend: { value: 'customers' } }, result)
    ).toEqual({
      kind: 'trend',
      points: [{ key: '2026-01-01', value: 7 }],
      valueLabel: '고객 수',
    });
    expect(answerModel({ shape: 'trend' }, result)).toMatchObject({
      valueLabel: '금액',
    });
    expect(
      answerModel({ shape: 'trend', trend: { value: 'orders' } }, result)
    ).toMatchObject({ valueLabel: '주문 수' });
  });

  it('grid: 근거 고객 수만, 0 이어도', () => {
    expect(answerModel({ shape: 'grid' }, base)).toEqual({
      kind: 'grid',
      total: 0,
    });
  });
});
