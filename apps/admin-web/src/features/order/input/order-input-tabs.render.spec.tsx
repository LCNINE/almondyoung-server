/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';

import { OrderInputTabs } from './order-input-tabs';

describe('주문입력 탭', () => {
  it('건별과 대량 링크 두 개를 건별·대량 주소로 잇는다', () => {
    render(<OrderInputTabs current="single" />);

    expect(
      screen.getByRole('link', { name: '건별' }).getAttribute('href')
    ).toBe('/order/manual-single');
    expect(
      screen.getByRole('link', { name: '대량' }).getAttribute('href')
    ).toBe('/order/manual-bulk');
  });

  it('지금 화면만 aria-current 를 단다', () => {
    render(<OrderInputTabs current="bulk" />);

    expect(
      screen.getByRole('link', { name: '대량' }).getAttribute('aria-current')
    ).toBe('page');
    expect(
      screen.getByRole('link', { name: '건별' }).getAttribute('aria-current')
    ).toBeNull();
  });

  it('높이는 32px 이다', () => {
    render(<OrderInputTabs current="single" />);

    expect(screen.getByRole('link', { name: '건별' }).className).toContain(
      'h-8'
    );
  });
});
