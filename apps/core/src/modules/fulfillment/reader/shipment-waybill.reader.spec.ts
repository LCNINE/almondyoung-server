import { readPendingCancellationLines } from './pending-cancellations';

describe('readPendingCancellationLines', () => {
  const line = (shipmentLineId: unknown, qty: unknown) => ({ shipmentLineId, expectedLineVersion: 1, qty });
  it.each([
    [
      '대기 중인 취소의 줄과 수량',
      { pendingIntent: { kind: 'cancel_outstanding', lines: [line('a', 1), line('b', 2)] } },
      [
        { shipmentLineId: 'a', qty: 1 },
        { shipmentLineId: 'b', qty: 2 },
      ],
    ],
    ['다른 종류의 의도는 없음', { pendingIntent: { kind: 'other', lines: [line('a', 1)] } }, null],
    ['줄 모양이 어긋나면 없음', { pendingIntent: { kind: 'cancel_outstanding', lines: [line('a', '1')] } }, null],
    ['줄이 비면 없음', { pendingIntent: { kind: 'cancel_outstanding', lines: [] } }, null],
    ['스냅샷이 없으면 없음', null, null],
  ])('%s', (_name, snapshot, expected) => {
    expect(readPendingCancellationLines(snapshot)).toEqual(expected);
  });
});
