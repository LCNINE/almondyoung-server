/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { useAllOptions } from './use-all-options';

const mockRows = jest.fn();
const mockLabels = jest.fn();

jest.mock('@/lib/services/products', () => ({
  useVariantRowsByMaster: (_id: string, opts: { page: number }) =>
    mockRows(opts.page),
  useVariantsBatch: (ids: string[]) => mockLabels(ids),
}));

const variant = (id: string, variantName = '', price = 0) => ({
  id,
  variantName,
  price,
  status: 'active',
});
const target = {
  masterId: 'm',
  variantCount: 150,
  previews: [{ variantId: 'a', name: '빨강', price: 1000, status: 'active' }],
};

beforeEach(() => {
  mockRows.mockReset();
  mockLabels.mockReset().mockReturnValue({ data: undefined });
});

describe('useAllOptions', () => {
  it('이름과 가격은 미리보기를 먼저 쓰고 이름 없는 옵션만 따로 묻는다', () => {
    mockRows.mockReturnValue({
      data: {
        data: [variant('a', '', 5), variant('b', '파랑', 20), variant('c')],
        total: 3,
      },
    });
    mockLabels.mockReturnValue({
      data: new Map([['c', { optionLabel: '초록' }]]),
    });

    const { result } = renderHook(() => useAllOptions(target));

    expect(mockLabels).toHaveBeenCalledWith(['c']);
    expect(result.current.options).toEqual([
      { variantId: 'a', name: '빨강', price: 1000, status: 'active' },
      { variantId: 'b', name: '파랑', price: 20, status: 'active' },
      { variantId: 'c', name: '초록', price: null, status: 'active' },
    ]);
  });

  it('다음 쪽을 받는 동안 쪽을 지키고 옵션이 줄면 마지막 쪽으로 간다', () => {
    mockRows.mockReturnValue({ data: { data: [], total: 150 } });
    const { result, rerender } = renderHook(() => useAllOptions(target));

    mockRows.mockReturnValue({ data: undefined });
    act(() => result.current.setPage(2));
    expect(result.current.page).toBe(2);
    expect(result.current.total).toBe(150);

    mockRows.mockReturnValue({ data: { data: [], total: 80 } });
    rerender();
    expect(result.current.page).toBe(1);
  });
});
