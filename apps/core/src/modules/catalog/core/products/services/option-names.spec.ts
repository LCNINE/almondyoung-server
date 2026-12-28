import type { OptionDiff } from '../../../catalog.types';
import { assertNewOptionNames, type StoredOptionNames } from './option-names';

const stored: StoredOptionNames = {
  groups: [{ groupId: 'g-1', name: '색상' }],
  values: [
    { groupId: 'g-1', valueId: 'v-1', name: '빨강' },
    { groupId: 'g-1', valueId: 'v-2', name: '파랑' },
    { groupId: 'g-2', valueId: 'v-3', name: '초록' },
  ],
};

const adding = (displayName: string): OptionDiff => ({
  addValues: [{ optionGroupId: 'g-1', values: [{ displayName }] }],
});

function codeOf(diff: OptionDiff): string | null {
  try {
    assertNewOptionNames(diff, stored);

    return null;
  } catch (error) {
    return error instanceof Error && 'getErrorCode' in error && typeof error.getErrorCode === 'function'
      ? error.getErrorCode()
      : 'unexpected';
  }
}

describe('assertNewOptionNames', () => {
  it.each(['빨강', ' 파랑 '])('같은 옵션 종류에 이미 있는 이름 %s 은 다시 넣지 않는다', (name) => {
    expect(codeOf(adding(name))).toBe('OPTION_NAME_TAKEN');
  });

  it('없는 이름이나 다른 옵션 종류에만 있는 이름은 넣는다', () => {
    expect(codeOf(adding('노랑'))).toBeNull();
    expect(codeOf(adding('초록'))).toBeNull();
  });

  it('같은 요청에서 지우거나 이름을 바꾼 값의 옛 이름은 넣는다', () => {
    expect(codeOf({ ...adding('빨강'), removeValues: [{ optionGroupId: 'g-1', optionValueIds: ['v-1'] }] })).toBeNull();
    expect(
      codeOf({
        ...adding('빨강'),
        modifyDisplay: [{ optionGroupId: 'g-1', values: [{ optionValueId: 'v-1', displayName: '분홍' }] }],
      }),
    ).toBeNull();
  });

  it('같은 요청에서 이름을 바꿔 생긴 이름은 넣지 않는다', () => {
    expect(
      codeOf({
        ...adding('분홍'),
        modifyDisplay: [{ optionGroupId: 'g-1', values: [{ optionValueId: 'v-1', displayName: '분홍' }] }],
      }),
    ).toBe('OPTION_NAME_TAKEN');
  });

  it('이미 있는 옵션 종류를 한 벌 더 만들지 않고, 지우고 다시 만드는 것은 받는다', () => {
    const add = [{ displayName: '색상', values: [{ displayName: '빨강' }] }];

    expect(codeOf({ add })).toBe('OPTION_NAME_TAKEN');
    expect(codeOf({ add, remove: ['g-1'] })).toBeNull();
    expect(codeOf({ add, modifyDisplay: [{ optionGroupId: 'g-1', displayName: '컬러' }] })).toBeNull();
  });

  it('이름을 늘리지 않는 변경은 막지 않는다', () => {
    expect(codeOf({ modifyDisplay: [{ optionGroupId: 'g-1', sortOrder: 2 }] })).toBeNull();
  });
});
