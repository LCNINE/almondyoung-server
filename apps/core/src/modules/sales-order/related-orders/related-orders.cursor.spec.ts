import { decodeRelatedCursor, encodeRelatedCursor } from './related-orders.cursor';

describe('같은 고객 주문 커서', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  it('마이크로초와 동일 시각의 주문 ID를 그대로 보존한다', () => {
    const at = '2026-12-29T02:43:21.123456Z';

    expect(decodeRelatedCursor(encodeRelatedCursor(at, id))).toEqual({ at, id });
  });

  it('형식이 틀린 커서를 거부한다', () => {
    expect(() => decodeRelatedCursor('not-a-cursor')).toThrow();
    expect(() => decodeRelatedCursor('a'.repeat(257))).toThrow();
    expect(() => decodeRelatedCursor(encodeRelatedCursor('2026-12-29T02:43:21.123Z', id))).toThrow();
  });
});
