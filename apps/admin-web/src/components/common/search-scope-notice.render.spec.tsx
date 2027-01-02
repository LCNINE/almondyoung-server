/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { SearchScopeNotice } from './search-scope-notice';

it('현재 통합검색이 주문번호·상품명으로 제한된 경우에만 범위를 알린다', () => {
  const { rerender } = render(
    <SearchScopeNotice active keyword="상품" scope="order-product" />
  );

  expect(screen.getByRole('status').textContent).toContain('주문번호·상품명만');

  rerender(<SearchScopeNotice active keyword="상품" scope="full" />);
  expect(screen.queryByRole('status')).toBeNull();

  rerender(
    <SearchScopeNotice active={false} keyword="상품" scope="order-product" />
  );
  expect(screen.queryByRole('status')).toBeNull();
});
