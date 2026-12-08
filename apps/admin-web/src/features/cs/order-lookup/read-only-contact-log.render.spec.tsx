/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { ReadOnlyContactLog } from './read-only-contact-log';

const mockUseOrderContacts = jest.fn();

jest.mock('@/lib/services/orders/order-cs', () => ({
  useOrderContacts: (...args: unknown[]) => mockUseOrderContacts(...args),
}));

it('shows contact records without a write control', () => {
  mockUseOrderContacts.mockReturnValue({
    data: [
      {
        id: 'contact-demo',
        at: '2026-12-07T00:00:00.000Z',
        outcome: 'reached',
        body: '가상 연락 기록',
      },
    ],
    isError: false,
  });

  render(<ReadOnlyContactLog salesOrderId="so-demo" />);

  expect(mockUseOrderContacts).toHaveBeenCalledWith('so-demo');
  expect(
    screen.getByRole('list', { name: '연락 기록 목록' }).textContent
  ).toContain('가상 연락 기록');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('marks stale records when refresh fails', () => {
  mockUseOrderContacts.mockReturnValue({
    data: [
      {
        id: 'contact-demo',
        at: '2026-12-07T00:00:00.000Z',
        outcome: 'reached',
        body: '가상 연락 기록',
      },
    ],
    isError: true,
  });

  render(<ReadOnlyContactLog salesOrderId="so-demo" />);

  expect(screen.getByRole('alert').textContent).toContain('이전 조회 결과');
  expect(
    screen.getByRole('list', { name: '연락 기록 목록' }).textContent
  ).toContain('가상 연락 기록');
});
