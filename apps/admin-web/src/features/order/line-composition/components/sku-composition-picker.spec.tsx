/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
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
  search.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    error: new Error('network'),
  } as never);

  render(<SkuSearchPanel {...props} />);

  expect(screen.getByRole('alert').textContent).toContain(
    '검색하지 못했습니다'
  );
  expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
});
