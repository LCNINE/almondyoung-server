/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { TopMenuPanel } from './top-menu-panel';

jest.mock('./menu-item-badges', () => ({ MenuItemBadges: () => null }));

const items = [
  { id: 'history', title: '주문내역 목록', path: '/order/history' },
  {
    id: 'step-3',
    title: '송장생성 단계',
    step: 3,
    children: [
      {
        id: 'waybill',
        title: '송장 출력',
        no: '3-1',
        path: '/order/waybill-issue',
      },
    ],
  },
];

it('묶음은 마우스를 올릴 때만 하위 메뉴를 펼치고, 고르면 닫으라고 알린다', () => {
  const onNavigate = jest.fn();
  render(<TopMenuPanel items={items} onNavigate={onNavigate} />);

  expect(
    screen.getByRole('link', { name: '주문내역 목록' }).getAttribute('href')
  ).toBe('/order/history');
  expect(screen.queryByText('송장 출력')).toBeNull();

  const group = screen.getByRole('button', { name: /송장생성 단계/ });
  fireEvent.mouseEnter(group.parentElement!);
  const link = screen.getByRole('link', { name: /송장 출력/ });
  expect(link.getAttribute('href')).toBe('/order/waybill-issue');

  link.addEventListener('click', (event) => event.preventDefault());
  fireEvent.click(link);
  expect(onNavigate).toHaveBeenCalled();

  fireEvent.mouseLeave(group.parentElement!);
  expect(screen.queryByText('송장 출력')).toBeNull();
});
