/** @jest-environment jsdom */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { OrderStatusSection } from './index';

jest.mock('@/lib/services/orders', () => ({
  useOrderStats: () => ({
    isLoading: false,
    data: {
      todayCount: 1,
      outboundRequested: 2,
      directShip: 3,
      cannotShip: 4,
      partialOutbound: 5,
      waitingMatching: 6,
      outboundComplete: 7,
    },
  }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe('주문 현황 카드', () => {
  const hrefOf = (label: string) => screen.getByText(label).closest('a')?.getAttribute('href') ?? null;

  it('출고불가·매칭대기는 정체 보드로, 직배송은 주문내역 직배송 목록으로 잇는다', () => {
    render(<OrderStatusSection />);

    expect(hrefOf('출고불가')).toBe('/order/stall-board?stage=reserve');
    expect(hrefOf('매칭대기')).toBe('/order/stall-board?stage=fo&state=awaiting_matching');
    expect(hrefOf('직배송')).toBe('/order/history?type=direct');
  });

  it('나머지 카드는 링크가 아니다', () => {
    render(<OrderStatusSection />);

    expect(hrefOf('출고요청')).toBeNull();
    expect(hrefOf('부분출고')).toBeNull();
    expect(hrefOf('출고완료')).toBeNull();
  });
});
