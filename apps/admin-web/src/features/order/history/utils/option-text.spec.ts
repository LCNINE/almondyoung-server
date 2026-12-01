import { optionTextOf } from './option-text';

describe('optionTextOf', () => {
  it('옵션 없는 상품과 옵션을 못 찾은 상품을 구분한다', () => {
    expect(optionTextOf({ optionName: '핑크', optionState: 'unknown' })).toBe(
      '핑크'
    );
    expect(optionTextOf({ optionState: 'known' })).toBe('단일상품');
    expect(optionTextOf({ optionState: 'loading' })).toBe('옵션 확인 중');
    expect(optionTextOf({ optionState: 'unknown' })).toBe('옵션 확인 안 됨');
  });
});
