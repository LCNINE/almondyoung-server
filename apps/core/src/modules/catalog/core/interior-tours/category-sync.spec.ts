import { BadRequestError } from '@app/shared';
import { planCategorySync } from './category-sync';

const existing = [
  { id: 'a', name: '미용실' },
  { id: 'b', name: '네일샵' },
];

describe('planCategorySync', () => {
  it('새 항목은 creates 로 분류한다', () => {
    const plan = planCategorySync(existing, [{ id: 'a', name: '미용실' }, { name: ' 속눈썹 ' }]);

    expect(plan.creates).toEqual([{ name: '속눈썹', sortOrder: 1 }]);
  });

  it('id 가 있는 항목은 updates 로 두고 순서는 인덱스다', () => {
    const plan = planCategorySync(existing, [
      { id: 'b', name: '네일' },
      { id: 'a', name: '미용실' },
    ]);

    expect(plan.updates).toEqual([
      { id: 'b', name: '네일', sortOrder: 0 },
      { id: 'a', name: '미용실', sortOrder: 1 },
    ]);
  });

  it('items 에 없는 기존 id 는 deletes 로 분류한다', () => {
    const plan = planCategorySync(existing, [{ id: 'a', name: '미용실' }]);

    expect(plan.deletes).toEqual(['b']);
  });

  it('빈 이름을 거부한다', () => {
    expect(() => planCategorySync(existing, [{ name: '   ' }])).toThrow(new BadRequestError('업종 이름을 입력하세요.'));
  });

  it('trim 한 뒤 같은 이름이 둘이면 거부한다', () => {
    expect(() => planCategorySync(existing, [{ name: '속눈썹' }, { name: ' 속눈썹' }])).toThrow(
      new BadRequestError('같은 이름의 업종이 있습니다: 속눈썹'),
    );
  });

  it('기존에 없는 id 를 거부한다', () => {
    expect(() => planCategorySync(existing, [{ id: 'zzz', name: '속눈썹' }])).toThrow(
      new BadRequestError('업종을 찾을 수 없습니다.'),
    );
  });
});
