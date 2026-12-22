import type { MasterVersionDto } from '@/lib/types/dto/products';
import { usesEditorScreen } from './editor-screen';

function version(
  id: string,
  status: MasterVersionDto['status'],
  children: MasterVersionDto[] = []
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
    updatedAt: '',
  };
}

describe('usesEditorScreen', () => {
  it('판매 중 버전이 없는 상품의 드래프트에만 새 화면을 쓴다', () => {
    expect(usesEditorScreen([version('d', 'draft')], 'd')).toBe(true);
    expect(
      usesEditorScreen([version('i', 'inactive', [version('d', 'draft')])], 'd')
    ).toBe(true);
  });

  it('판매 중 상품의 드래프트는 지금 화면을 쓴다', () => {
    const tree = [version('a', 'active', [version('d', 'draft')])];

    expect(usesEditorScreen(tree, 'd')).toBe(false);
    expect(usesEditorScreen(tree, 'a')).toBe(false);
  });

  it('드래프트가 아니거나 없는 버전은 지금 화면을 쓴다', () => {
    expect(usesEditorScreen([version('i', 'inactive')], 'i')).toBe(false);
    expect(usesEditorScreen([version('d', 'draft')], 'other')).toBe(false);
  });
});
