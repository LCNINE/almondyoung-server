import type { StockHistoryDto } from '@/lib/types/dto/inventory';
import { stockMoves } from './stock-moves';

const event = (over: Partial<StockHistoryDto> = {}): StockHistoryDto => ({
  id: 'e',
  skuId: 'sku-1',
  transitionType: 'RECEIVE',
  toWarehouseId: 'w-1',
  toState: 'ON_HAND',
  quantity: 5,
  occurredAt: '2026-12-17T01:00:00.000Z',
  recordedAt: '2026-12-17T01:00:00.000Z',
  eventStatus: 'POSTED',
  ...over,
});
const at = (minute: number) => {
  const time = `2026-12-17T01:0${minute}:00.000Z`;

  return { occurredAt: time, recordedAt: time };
};
const out = (over: Partial<StockHistoryDto> = {}) =>
  event({
    transitionType: 'ADJUST_DOWN',
    fromWarehouseId: 'w-1',
    fromState: 'ON_HAND',
    toWarehouseId: null,
    toState: null,
    ...over,
  });
const lefts = (rows: StockHistoryDto[], onHand: number | null) =>
  stockMoves(rows, 'w-1', onHand).map((move) => [move.event.id, move.left]);

it('서버가 준 오래된 순서를 뒤집어 지금 재고에서 거꾸로 센다', () => {
  expect(
    lefts(
      [
        event({ id: 'e1', quantity: 9, ...at(1) }),
        out({ id: 'e2', quantity: 2, ...at(2) }),
        event({ id: 'e3', quantity: 3, ...at(3) }),
      ],
      10
    )
  ).toEqual([
    ['e3', 10],
    ['e2', 7],
    ['e1', 9],
  ]);
});

it('이 창고의 정상 재고가 바뀌지 않은 기록은 뺀다', () => {
  expect(
    lefts(
      [
        event({ id: 'e1', ...at(1) }),
        event({
          id: 'shelf',
          transitionType: 'MOVE',
          fromWarehouseId: 'w-1',
          fromState: 'ON_HAND',
          ...at(2),
        }),
        event({ id: 'bad', toState: 'DEFECTIVE', ...at(3) }),
        out({
          id: 'defect',
          quantity: 1,
          toWarehouseId: 'w-1',
          toState: 'DEFECTIVE',
          ...at(4),
        }),
      ],
      4
    )
  ).toEqual([
    ['defect', 4],
    ['e1', 5],
  ]);
});

it('지금 재고를 모르면 모두 비운다', () => {
  expect(lefts([event({ id: 'e1' })], null)).toEqual([['e1', null]]);
});

it('같은 시각 묶음은 순서를 몰라 모두 비우고 합만 이전 기록에 쓴다', () => {
  expect(
    lefts(
      [
        event({ id: 'old', quantity: 10, ...at(1) }),
        out({ id: 'a', quantity: 1, ...at(2) }),
        out({ id: 'b', quantity: 2, ...at(2), recordedAt: at(3).recordedAt }),
        event({ id: 'new', quantity: 4, ...at(4) }),
      ],
      11
    )
  ).toEqual([
    ['new', 11],
    ['b', null],
    ['a', null],
    ['old', 10],
  ]);
});

it('묶음 안에서 잠깐 0 보다 작아져도 합이 맞으면 이전 기록을 채운다', () => {
  expect(
    lefts(
      [
        event({ id: 'old', quantity: 3, ...at(1) }),
        out({ id: 'a', quantity: 3, ...at(2) }),
        event({ id: 'b', quantity: 5, ...at(2) }),
      ],
      5
    ).at(-1)
  ).toEqual(['old', 3]);
});

it('거꾸로 세다 0 보다 작아지면 그 아래는 비운다', () => {
  expect(
    lefts(
      [
        event({ id: 'e1', ...at(1) }),
        event({ id: 'e2', ...at(2) }),
        event({ id: 'e3', ...at(3) }),
      ],
      7
    )
  ).toEqual([
    ['e3', 7],
    ['e2', 2],
    ['e1', null],
  ]);
});
