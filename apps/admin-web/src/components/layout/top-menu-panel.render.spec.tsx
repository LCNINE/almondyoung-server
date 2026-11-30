/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { TopMenuPanel } from './top-menu-panel';

jest.mock('./menu-item-badges', () => ({ MenuItemBadges: () => null }));

const items = [
  { id: 'history', title: '주문내역 목록', path: '/order/history' },
  {
    id: 'shipping',
    title: '송장생성 단계',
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

it('묶음을 눌렀을 때 갈 곳이 있으면 하위 메뉴를 고르지 않아도 그 묶음을 알린다', () => {
  const onGroupClick = jest.fn();
  render(
    <TopMenuPanel
      items={items}
      onNavigate={jest.fn()}
      onGroupClick={onGroupClick}
    />
  );

  const group = screen.getByRole('button', { name: /송장생성 단계/ });
  fireEvent.mouseEnter(group.parentElement!);
  fireEvent.click(group);

  expect(onGroupClick).toHaveBeenCalledWith('shipping');
  expect(screen.getByText('송장 출력')).toBeTruthy();
});

it('STEP 메뉴는 단계 이름과 번호 없이 모든 항목을 한 줄로 보인다', () => {
  render(
    <TopMenuPanel
      items={items.map((item) => (item.children ? { ...item, step: 3 } : item))}
      onNavigate={jest.fn()}
    />
  );

  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    '주문내역 목록',
    '송장 출력',
  ]);
  expect(screen.queryByText(/송장생성 단계/)).toBeNull();
});
