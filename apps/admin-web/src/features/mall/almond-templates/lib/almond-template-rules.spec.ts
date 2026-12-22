import type { AdminAlmondTemplateDto } from '@/lib/types/dto/products';
import {
  almondTemplateEditorUrl,
  almondTemplateKindLabel,
  countByTab,
  filterAlmondTemplates,
  isAlmondTemplateId,
  kindFilterOptions,
  KIND_FILTER_ALL,
  KIND_FILTER_NONE,
} from './almond-template-rules';

function template(
  overrides: Partial<AdminAlmondTemplateDto>
): AdminAlmondTemplateDto {
  return {
    id: 't1',
    title: '봄 이벤트 배너',
    productId: 'p1',
    kind: 'pet',
    size: '600x1800',
    colors: ['#ffffff'],
    industry: '미용·뷰티',
    purpose: '이벤트·홍보',
    status: 'draft',
    createdBy: 'u1',
    updatedBy: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-02T00:00:00.000Z',
    ...overrides,
  };
}

const templates = [
  template({ id: 'a', title: '봄 이벤트 배너', kind: 'pet', status: 'draft' }),
  template({
    id: 'b',
    title: '가격표 기본',
    kind: 'menu',
    status: 'published',
  }),
  template({ id: 'c', title: '옛 시안', kind: null, status: 'published' }),
];

describe('아몬드템플릿 목록 필터', () => {
  it('탭별 건수를 센다', () => {
    expect(countByTab(templates)).toEqual({ all: 3, draft: 1, published: 2 });
  });

  it('상태·상품유형·제목을 함께 거른다', () => {
    const ids = (tab: 'all' | 'draft' | 'published', kind: string, q: string) =>
      filterAlmondTemplates(templates, { tab, kind, q }).map((t) => t.id);

    expect(ids('all', KIND_FILTER_ALL, '')).toEqual(['a', 'b', 'c']);
    expect(ids('published', KIND_FILTER_ALL, '')).toEqual(['b', 'c']);
    expect(ids('all', 'menu', '')).toEqual(['b']);
    expect(ids('all', KIND_FILTER_NONE, '')).toEqual(['c']);
    expect(ids('all', KIND_FILTER_ALL, ' 이벤트 ')).toEqual(['a']);
  });

  it('만든 사람으로 거르고, 고르지 않으면 모두 보인다', () => {
    const mixed = [
      template({ id: 'a', createdBy: 'me' }),
      template({ id: 'b', createdBy: 'other', updatedBy: 'me' }),
    ];
    const ids = (createdBy?: string) =>
      filterAlmondTemplates(mixed, {
        tab: 'all',
        kind: KIND_FILTER_ALL,
        q: '',
        createdBy,
      }).map((t) => t.id);

    expect(ids('me')).toEqual(['a']);
    expect(ids()).toEqual(['a', 'b']);
  });

  it('모르는 kind 는 값 그대로, 없는 kind 는 미지정으로 보인다', () => {
    expect(almondTemplateKindLabel('pet')).toBe('PET 입간판·X배너');
    expect(almondTemplateKindLabel('sticker')).toBe('sticker');
    expect(almondTemplateKindLabel(null)).toBe('미지정');

    const values = kindFilterOptions([
      ...templates,
      template({ kind: 'sticker' }),
    ]).map((o) => o.value);
    expect(values).toContain('sticker');
    expect(values[values.length - 1]).toBe(KIND_FILTER_NONE);
  });
});

describe('스토어프론트 편집기 주소', () => {
  it('디자이너 모드로 열고 템플릿이 있으면 id 를 싣는다', () => {
    expect(almondTemplateEditorUrl('https://almondyoung.com/', 'kr')).toBe(
      'https://almondyoung.com/kr/almond-template?mode=designer'
    );
    expect(almondTemplateEditorUrl('https://almondyoung.com', 'kr', 't1')).toBe(
      'https://almondyoung.com/kr/almond-template?mode=designer&template=t1'
    );
  });

  it('기본 주소가 없으면 null 이다', () => {
    expect(almondTemplateEditorUrl('', 'kr', 't1')).toBeNull();
  });
});

describe('게시 페이지 주소의 템플릿 id', () => {
  it('UUID 만 템플릿 id 로 받는다', () => {
    expect(isAlmondTemplateId('0b9d2c7e-4f1a-4c3b-9d2e-1a2b3c4d5e6f')).toBe(
      true
    );
    expect(isAlmondTemplateId('../users')).toBe(false);
    expect(isAlmondTemplateId('')).toBe(false);
  });
});
