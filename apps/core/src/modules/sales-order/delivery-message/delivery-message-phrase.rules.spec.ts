import { BadRequestError } from '@app/shared';
import { normalizeDeliveryMessagePhrase } from './delivery-message-phrase.rules';

describe('normalizeDeliveryMessagePhrase', () => {
  it('앞뒤 빈칸을 떼고 안쪽 빈칸은 하나로 줄인다', () => {
    expect(normalizeDeliveryMessagePhrase('  문자 \n  먼저 ')).toBe('문자 먼저');
  });

  it.each(['문자', '가'.repeat(30), ` ${'가'.repeat(30)} `, '%할인', '빨리_'])('받는다: %s', (raw) => {
    expect(normalizeDeliveryMessagePhrase(raw)).toBe(raw.trim());
  });

  it.each(['', '   ', '가', ' 가 ', '😀', '가'.repeat(31)])('길이가 맞지 않으면 거절한다: "%s"', (raw) => {
    expect(() => normalizeDeliveryMessagePhrase(raw)).toThrow(
      new BadRequestError('문구는 2자 이상 30자 이하여야 합니다.'),
    );
  });

  it.each(['12', '비번 1', '#빨리', '빨리*', '＃빨리', '빨리＊', '１２', '현관 ٣', '१२'])(
    '숫자와 #, * 는 거절한다: %s',
    (raw) => {
      expect(() => normalizeDeliveryMessagePhrase(raw)).toThrow(
        new BadRequestError('문구에는 숫자, #, * 를 넣을 수 없습니다.'),
      );
    },
  );
});
