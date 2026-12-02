/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { StockHoldStatus } from './stock-hold-status';

const hold = {
  excluded: { reason: '내부 사유', at: null },
  shipHold: {
    reason: '고객 요청',
    at: null,
    until: '2099-03-01T15:00:00.000Z',
  },
};

it('Core가 준 두 보류 상태만 표시하고 사유·해제 시각·쓰기 버튼은 숨긴다', () => {
  render(<StockHoldStatus hold={hold} />);

  expect(screen.getByText('배정 제외')).toBeTruthy();
  expect(screen.getByText('발송 보류')).toBeTruthy();
  expect(screen.queryByText('내부 사유')).toBeNull();
  expect(screen.queryByText('고객 요청')).toBeNull();
  expect(screen.queryByText(/2099/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('보류가 없으면 표시하지 않는다', () => {
  const { container } = render(
    <StockHoldStatus hold={{ excluded: null, shipHold: null }} />
  );

  expect(container.firstChild).toBeNull();
});
