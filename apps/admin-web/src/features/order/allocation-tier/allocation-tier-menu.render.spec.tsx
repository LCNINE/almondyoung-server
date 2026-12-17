/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AllocationTierBadge } from './allocation-tier-badge';
import { AllocationTierMenu } from './allocation-tier-menu';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

const items = () =>
  screen
    .getAllByRole('menuitemradio')
    .map((item) => [item.textContent, item.getAttribute('aria-checked')]);

it('순위 넷을 보이고 지금 순위에 표시를 붙이며, 고르면 그 순위를 넘긴다', async () => {
  const onPick = jest.fn();
  render(<AllocationTierMenu current="hold" onPick={onPick} />);

  await userEvent.click(screen.getByRole('button', { name: '순위 바꾸기' }));
  expect(items()).toEqual([
    ['우선', 'false'],
    ['보통', 'false'],
    ['후순위', 'false'],
    ['배정 보류', 'true'],
  ]);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '우선' }));
  expect(onPick).toHaveBeenCalledWith('priority');
});

it('순위가 섞였으면 어느 항목에도 표시가 없다', async () => {
  render(<AllocationTierMenu current="mixed" onPick={jest.fn()} />);

  await userEvent.click(screen.getByRole('button', { name: '순위 바꾸기' }));
  expect(items().every(([, checked]) => checked === 'false')).toBe(true);
});

it('label 을 주면 트리거 이름이 되고, 없으면 «순위 바꾸기»', () => {
  const { rerender } = render(
    <AllocationTierMenu current={null} onPick={jest.fn()} label="주문 A-1 순위 바꾸기" />
  );
  expect(screen.getByRole('button', { name: '주문 A-1 순위 바꾸기' })).toBeTruthy();
  rerender(<AllocationTierMenu current={null} onPick={jest.fn()} />);
  expect(screen.getByRole('button', { name: '순위 바꾸기' })).toBeTruthy();
});

it('배지: 보통·모르는 값은 그리지 않고, 보류·섞임은 그 이름을 보인다', () => {
  const { container, rerender } = render(<AllocationTierBadge tier="normal" />);
  expect(container.textContent).toBe('');
  rerender(<AllocationTierBadge tier={null} />);
  expect(container.textContent).toBe('');
  rerender(<AllocationTierBadge tier="hold" />);
  expect(container.textContent).toBe('배정 보류');
  rerender(<AllocationTierBadge tier="mixed" />);
  expect(container.textContent).toBe('순위 섞임');
});
