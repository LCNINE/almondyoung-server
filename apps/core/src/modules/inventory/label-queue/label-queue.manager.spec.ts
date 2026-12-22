import { assertExpectedLines, LabelQueueChangedError } from './label-queue.manager';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pending = [
  { id: A, copies: 3 },
  { id: B, copies: 5 },
];

describe('assertExpectedLines', () => {
  it('화면 매수가 저장 매수와 같으면 통과한다', () => {
    expect(() =>
      assertExpectedLines(
        pending,
        [A, B],
        [
          { id: B, copies: 5 },
          { id: A, copies: 3 },
        ],
      ),
    ).not.toThrow();
  });

  it('한 줄이라도 매수가 다르면 LABEL_QUEUE_CHANGED 로 거절한다', () => {
    const run = () =>
      assertExpectedLines(
        pending,
        [A, B],
        [
          { id: A, copies: 3 },
          { id: B, copies: 4 },
        ],
      );

    expect(run).toThrow(LabelQueueChangedError);

    try {
      run();
    } catch (err) {
      expect(err).toBeInstanceOf(LabelQueueChangedError);
      expect(err instanceof LabelQueueChangedError && err.getErrorCode()).toBe('LABEL_QUEUE_CHANGED');
      expect(err instanceof LabelQueueChangedError && err.getHttpStatus()).toBe(409);
    }
  });

  it('미입고 줄이 없거나(입고됨·사라짐) 화면 값이 빠진 줄이 있으면 거절한다', () => {
    expect(() =>
      assertExpectedLines(
        [{ id: A, copies: 3 }],
        [A, B],
        [
          { id: A, copies: 3 },
          { id: B, copies: 5 },
        ],
      ),
    ).toThrow(LabelQueueChangedError);
    expect(() => assertExpectedLines(pending, [A, B], [{ id: A, copies: 3 }])).toThrow(LabelQueueChangedError);
  });

  it('화면 값을 보내지 않으면 비교하지 않는다', () => {
    expect(() => assertExpectedLines([], [A, B], undefined)).not.toThrow();
  });
});
