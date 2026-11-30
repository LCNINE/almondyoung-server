/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { type MenuItem } from '@/lib/utils/menu';
import { useCollapsedGroups } from './use-collapsed-groups';

const items: MenuItem[] = [
  {
    id: 'step-1',
    title: '주문접수 단계',
    step: 1,
    children: [
      { id: 'bulk', title: '일괄 주문입력', path: '/order/manual-bulk' },
      { id: 'single', title: '단건 주문입력', path: '/order/manual-single' },
    ],
  },
];

function setup(activeItem: string, address: string) {
  return renderHook(
    (props: { activeItem: string; address: string }) =>
      useCollapsedGroups(items, props.activeItem, props.address),
    { initialProps: { activeItem, address } }
  );
}

describe('useCollapsedGroups', () => {
  it('아무것도 접지 않은 채로 시작한다', () => {
    const { result } = setup('bulk', '/order/manual-bulk');

    expect(result.current.collapsedItems).toEqual([]);
  });

  it('묶음을 접은 채 같은 화면에 머물면 접힌 채로 둔다', () => {
    const { result, rerender } = setup('bulk', '/order/manual-bulk');

    act(() => result.current.toggleCollapsed('step-1'));
    rerender({ activeItem: 'bulk', address: '/order/manual-bulk' });

    expect(result.current.collapsedItems).toEqual(['step-1']);
  });

  it('활성 항목 id 가 같아도 화면을 옮기면 접힌 묶음을 다시 펼친다', () => {
    const { result, rerender } = setup('bulk', '/order/manual-bulk');

    act(() => result.current.toggleCollapsed('step-1'));
    rerender({ activeItem: 'bulk', address: '/order/manual-single' });

    expect(result.current.collapsedItems).toEqual([]);
  });

  it('주소의 쿼리만 바뀌어도 접힌 묶음을 다시 펼친다', () => {
    const { result, rerender } = setup('bulk', '/order/stall-board?stage=reserve');

    act(() => result.current.toggleCollapsed('step-1'));
    rerender({ activeItem: 'bulk', address: '/order/stall-board' });

    expect(result.current.collapsedItems).toEqual([]);
  });

  it('활성 항목이 바뀌어도 접힌 묶음을 다시 펼친다', () => {
    const { result, rerender } = setup('bulk', '/order/manual-bulk');

    act(() => result.current.toggleCollapsed('step-1'));
    rerender({ activeItem: 'single', address: '/order/manual-single' });

    expect(result.current.collapsedItems).toEqual([]);
  });
});
