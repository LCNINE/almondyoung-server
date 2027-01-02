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

  it('표시 변경은 순서대로 쌓이고, 이름이 없는 뒤 변경은 앞의 이름을 지킨다', () => {
    const rename = (displayName?: string) => ({
      optionGroupId: 'g-1',
      displayName,
      values: [{ optionValueId: 'v-1', displayName, sortOrder: 3 }],
    });

    expect(codeOf({ ...adding('빨강'), modifyDisplay: [rename('분홍'), rename()] })).toBeNull();
    expect(codeOf({ ...adding('분홍'), modifyDisplay: [rename('분홍'), rename()] })).toBe('OPTION_NAME_TAKEN');
    expect(codeOf({ ...adding('분홍'), modifyDisplay: [rename('분홍'), rename('와인')] })).toBeNull();
    expect(
      codeOf({ add: [{ displayName: '색상', values: [] }], modifyDisplay: [rename('컬러'), rename()] }),
    ).toBeNull();
  });

  it('번호의 대소문자가 달라도 같은 옵션으로 본다', () => {
    const add = [{ displayName: '색상', values: [] }];

    expect(codeOf({ addValues: [{ optionGroupId: 'G-1', values: [{ displayName: '빨강' }] }] })).toBe(
      'OPTION_NAME_TAKEN',
    );
    expect(codeOf({ ...adding('빨강'), removeValues: [{ optionGroupId: 'G-1', optionValueIds: ['V-1'] }] })).toBeNull();
    expect(codeOf({ add, remove: ['G-1'] })).toBeNull();
    expect(codeOf({ add, modifyDisplay: [{ optionGroupId: 'G-1', displayName: '컬러' }] })).toBeNull();
    expect(
      codeOf({
        ...adding('빨강'),
        modifyDisplay: [{ optionGroupId: 'G-1', values: [{ optionValueId: 'V-1', displayName: '분홍' }] }],
      }),
    ).toBeNull();
  });

  it('값 목록이 null 이면 없는 것으로 본다', () => {
    const diff: OptionDiff = JSON.parse(
      '{"modifyDisplay":[{"optionGroupId":"g-1","sortOrder":2,"values":null}],"addValues":[{"optionGroupId":"g-1","values":[{"displayName":"노랑"}]}],"remove":null,"add":null}',
    );

    expect(codeOf(diff)).toBeNull();
  });

  it('한 요청에서 같은 새 이름을 두 번 넣지 않는다', () => {
    const twice = [{ displayName: '노랑' }, { displayName: ' 노랑 ' }];
    const size = { displayName: '크기', values: [{ displayName: 'S' }] };

    expect(codeOf({ addValues: [{ optionGroupId: 'g-1', values: twice }] })).toBe('OPTION_NAME_TAKEN');
    expect(
      codeOf({
        addValues: [
          { optionGroupId: 'g-1', values: [{ displayName: '노랑' }] },
          { optionGroupId: 'G-1', values: [{ displayName: '노랑' }] },
        ],
      }),
    ).toBe('OPTION_NAME_TAKEN');
    expect(codeOf({ add: [size, size] })).toBe('OPTION_NAME_TAKEN');
    expect(codeOf({ add: [{ displayName: '크기', values: twice }] })).toBe('OPTION_NAME_TAKEN');
    expect(codeOf({ add: [size, { displayName: '굵기', values: [{ displayName: 'S' }] }], ...adding('S') })).toBeNull();
  });

  it('기존 화면이 이름과 순서를 함께 보내는 요청은 그대로 받는다', () => {
    expect(
      codeOf({
        modifyDisplay: [
          {
            optionGroupId: 'g-1',
            displayName: '색상',
            sortOrder: 1,
            values: [{ optionValueId: 'v-1', displayName: '빨강', sortOrder: 2 }],
          },
        ],
        addValues: [{ optionGroupId: 'g-1', values: [{ displayName: '노랑', sortOrder: 3 }] }],
        removeValues: [{ optionGroupId: 'g-1', optionValueIds: ['v-2'] }],
      }),
    ).toBeNull();
  });

  it('이름을 늘리지 않는 변경은 막지 않는다', () => {
    expect(codeOf({ modifyDisplay: [{ optionGroupId: 'g-1', sortOrder: 2 }] })).toBeNull();
  });
});
