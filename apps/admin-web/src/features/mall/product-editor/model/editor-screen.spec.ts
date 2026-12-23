import type { MasterVersionDto } from '@/lib/types/dto/products';
import { chooseVersion } from './editor-screen';

function version(
  id: string,
  status: MasterVersionDto['status'],
  children: MasterVersionDto[] = [],
  updatedAt = ''
): MasterVersionDto {
  return {
    id,
    masterId: 'm-1',
    version: 1,
    status,
    name: '젤',
    parentVersionId: null,
    children,
    createdAt: '',
    updatedAt,
  };
}

describe('chooseVersion', () => {
  it('판매 중 버전이 없는 상품은 드래프트만 연다', () => {
    const tree = [version('i', 'inactive', [version('d', 'draft')])];

    expect(chooseVersion(tree, 'd')).toMatchObject({
      target: { id: 'd' },
      active: null,
    });
    expect(chooseVersion(tree, 'i')).toBeNull();
    expect(chooseVersion(tree, null)).toBeNull();
  });

  it('버전을 고르지 않으면 드래프트가 있어도 판매 중 버전을 연다', () => {
    const tree = [
      version('a', 'active', [
        version('old', 'draft', [], '2026-01-01'),
        version('new', 'draft', [], '2026-02-01'),
      ]),
    ];
    const chosen = chooseVersion(tree, null);

    expect(chosen?.target.id).toBe('a');
    expect(chosen?.drafts.map((draft) => draft.id)).toEqual(['new', 'old']);
  });

  it('판매 중 상품의 드래프트는 판매 중 버전과 함께 연다', () => {
    const tree = [version('a', 'active', [version('d', 'draft')])];

    expect(chooseVersion(tree, 'd')).toMatchObject({
      target: { id: 'd' },
      active: { id: 'a' },
    });
  });

  it('지난 버전이거나 없는 버전이면 열지 않는다', () => {
    const tree = [version('a', 'active'), version('i', 'inactive')];

    expect(chooseVersion(tree, 'i')).toBeNull();
    expect(chooseVersion(tree, 'other')).toBeNull();
  });
});
