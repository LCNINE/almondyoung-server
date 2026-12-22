import { BadRequestError } from '@app/shared';
import { assertExpectedLines, assertExpectedShape, LabelQueueChangedError } from './label-queue.manager';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const pending = [
  { id: A, copies: 3, deleted: false },
  { id: B, copies: 5, deleted: false },
];
const seen = [
  { id: B, copies: 5 },
  { id: A, copies: 3 },
];

describe('assertExpectedLines', () => {
  it('화면 매수가 저장 매수와 같으면 통과한다', () => {
    expect(() => assertExpectedLines(pending, [A, B], seen)).not.toThrow();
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

  it('미입고 줄이 없으면(입고됨·사라짐) 거절한다', () => {
    expect(() => assertExpectedLines([pending[0]], [A, B], seen)).toThrow(LabelQueueChangedError);
  });

  it('매수가 같아도 그 옵션이 삭제됐으면 거절한다', () => {
    expect(() => assertExpectedLines([pending[0], { ...pending[1], deleted: true }], [A, B], seen)).toThrow(
      LabelQueueChangedError,
    );
  });

  it('화면 값을 보내지 않으면 비교하지 않는다', () => {
    expect(() => assertExpectedLines([], [A, B], undefined)).not.toThrow();
  });
});

describe('assertExpectedShape', () => {
  it('입고할 줄마다 한 번씩 오면 통과하고, 값을 보내지 않아도 통과한다', () => {
    expect(() => assertExpectedShape([A, B], seen)).not.toThrow();
    expect(() => assertExpectedShape([A, B], undefined)).not.toThrow();
  });

  it.each([
    [
      '같은 id 가 두 번',
      [
        { id: A, copies: 3 },
        { id: A.toUpperCase(), copies: 3 },
        { id: B, copies: 5 },
      ],
    ],
    [
      '입고 대상이 아닌 id',
      [
        { id: A, copies: 3 },
        { id: B, copies: 5 },
        { id: C, copies: 1 },
      ],
    ],
    ['입고 대상인데 빠진 id', [{ id: A, copies: 3 }]],
  ])('%s 오면 400 으로 거절한다', (_name, expected) => {
    expect(() => assertExpectedShape([A, B], expected)).toThrow(BadRequestError);
  });
});
