/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { CustomError } from '@/lib/api/customError';
import { useSkuSearch } from '@/lib/services/inventory';
import { SkuSearchPanel } from './sku-composition-picker';

jest.mock('@/lib/services/inventory', () => ({ useSkuSearch: jest.fn() }));

const search = jest.mocked(useSkuSearch);
const props = {
  query: '상품',
  onQueryChange: jest.fn(),
  picked: [],
  onAdd: jest.fn(),
};

beforeEach(() => search.mockReset());

it('재고 조회가 403이면 결과 없음 대신 필요한 권한을 보여준다', () => {
  search.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    error: new CustomError({ message: 'Forbidden', statusCode: 403 }),
  } as never);

  render(<SkuSearchPanel {...props} />);

  expect(screen.getByRole('alert').textContent).toContain(
    '필요한 권한: 재고 조회'
  );
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it('검색은 성공했고 항목이 0개일 때만 결과 없음을 보여준다', () => {
  search.mockReturnValue({
    data: { items: [] },
    isLoading: false,
    isError: false,
    error: null,
  } as never);

  render(<SkuSearchPanel {...props} />);

  expect(screen.getByText('검색 결과가 없습니다.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('그 밖의 검색 실패는 다시 시도할 길을 보여준다', () => {
  const refetch = jest.fn();
  search.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    error: new Error('network'),
    refetch,
  } as never);

  const view = render(<SkuSearchPanel {...props} />);

  expect(screen.getByRole('alert').textContent).toContain(
    '검색하지 못했습니다'
  );
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(refetch).toHaveBeenCalledTimes(1);

  search.mockReturnValue({
    data: { items: [{ id: 'sku-1', name: '재고 상품', suppliers: [] }] },
    isLoading: false,
    isError: false,
    error: null,
  } as never);
  view.rerender(<SkuSearchPanel {...props} />);

  expect(screen.getByText('재고 상품')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('검색 전과 불러오는 중에는 결과 없음이나 오류를 보이지 않는다', () => {
  search.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  } as never);
  const view = render(<SkuSearchPanel {...props} query="" />);
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  view.unmount();

  search.mockReturnValue({
    data: undefined,
    isLoading: true,
    isError: false,
    error: null,
  } as never);
  render(<SkuSearchPanel {...props} />);
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('검색 결과가 나온 뒤 검색어를 바꾸어도 디바운스 전에는 이전 결과를 유지한다', () => {
  search.mockReturnValue({
    data: { items: [{ id: 'sku-1', name: '이전 재고 상품', suppliers: [] }] },
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
  } as never);

  const view = render(<SkuSearchPanel {...props} />);
  view.rerender(<SkuSearchPanel {...props} query="다른 상품" />);

  expect(screen.getByText('이전 재고 상품')).toBeTruthy();
  expect(screen.queryByText('검색어를 입력해주세요')).toBeNull();
});
