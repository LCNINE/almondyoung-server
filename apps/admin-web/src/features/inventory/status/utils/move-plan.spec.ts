import { planMoves, sourcesOf, type MoveSource } from './move-plan';

const at = (
  locationId: string,
  locationCode: string,
  quantity: number
): MoveSource => ({ locationId, locationCode, quantity });

const row = (
  locationId: string,
  locationCode: string,
  quantity: number,
  stockState = 'ON_HAND'
) => ({ locationId, locationCode, locationName: null, stockState, quantity });

const plan = (sources: MoveSource[], picks?: Record<string, number>) =>
  planMoves([{ name: '펜 · 화이트', skuId: 's1', sources, picks }], 'to');

const line = (fromLocationId: string, quantity: number) => ({
  skuId: 's1',
  fromLocationId,
  toLocationId: 'to',
  quantity,
});

const skipped = (reason: string) => ({
  lines: [],
  skipped: [{ name: '펜 · 화이트', reason }],
});

it('정상 재고가 있는 선반만 코드 순으로 합쳐서 준다', () => {
  expect(
    sourcesOf([
      row('l2', 'C-02', 2),
      row('l1', 'C-01', 1),
      row('l3', 'C-03', 5, 'DEFECTIVE'),
      row('l4', 'C-04', 0),
      row('l2', 'C-02', 1),
    ])
  ).toEqual([at('l1', 'C-01', 1), at('l2', 'C-02', 3)]);
});

it('한 곳에 있으면 전량을 한 줄로 옮긴다', () => {
  expect(plan([at('l1', 'C-01', 4)])).toEqual({
    lines: [line('l1', 4)],
    skipped: [],
  });
});

it('두 곳 중 새 위치와 같은 곳은 빼고 나머지를 옮긴다', () => {
  expect(plan([at('l1', 'C-01', 2), at('to', 'D-01', 4)]).lines).toEqual([
    line('l1', 2),
  ]);
});

it('고른 수량이 있으면 그만큼만, 0 인 선반은 옮기지 않는다', () => {
  expect(
    plan([at('l1', 'C-01', 3), at('l2', 'C-02', 5)], { l1: 2, l2: 0 }).lines
  ).toEqual([line('l1', 2)]);
});

it.each([
  ['재고가 없으면', [], undefined, '옮길 재고가 없어요'],
  [
    '이미 새 위치에만 있으면',
    [at('to', 'D-01', 4)],
    undefined,
    '이미 그 위치에 있어요',
  ],
  [
    '수량이 모두 0 이면',
    [at('l1', 'C-01', 3), at('l2', 'C-02', 5)],
    { l1: 0, l2: 0 },
    '옮길 수량을 넣지 않았어요',
  ],
])('%s 건너뛴다', (_name, sources, picks, reason) => {
  expect(plan(sources, picks)).toEqual(skipped(reason));
});
