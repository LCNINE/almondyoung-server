import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inboundToastDetail,
  SaveToast,
  useSaveToast,
  type InboundToast,
} from './SaveToast';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const saved: InboundToast = { kind: 'saved', detail: '면봉 12개' };
const cancelled: InboundToast = { kind: 'cancelled', detail: '면봉 12개' };
const card = () => screen.getByRole('status').firstElementChild;

describe('SaveToast', () => {
  it('알림이 없으면 빈 알림 자리만 두고, 알림이 오가도 그 자리는 그대로다', () => {
    const { rerender } = render(<SaveToast toast={null} />);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    rerender(<SaveToast toast={saved} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('입고 완료면봉 12개');

    rerender(<SaveToast toast={cancelled} />);
    expect(screen.getByRole('status')).toBe(region);

    rerender(<SaveToast toast={null} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toBeEmptyDOMElement();
  });

  it('흰 카드에 결과 아이콘 원과 무엇을 몇 개인지 붙인다', () => {
    const { rerender } = render(<SaveToast toast={saved} />);
    expect(screen.getByRole('status').textContent).toBe('입고 완료면봉 12개');
    expect(card()).toHaveClass('toast-motion', 'bg-white');
    expect(screen.getByTestId('toast-icon').className).toContain(
      'bg-green-600'
    );

    rerender(<SaveToast toast={cancelled} />);
    expect(screen.getByRole('status').textContent).toBe('입고 취소면봉 12개');
    expect(screen.getByTestId('toast-icon').className).toContain('bg-zinc-600');

    rerender(
      <SaveToast
        toast={{ kind: 'warn', detail: '이 발주에 없는 상품이에요' }}
      />
    );
    expect(screen.getByRole('status').textContent).toBe(
      '이 발주에 없는 상품이에요'
    );
    expect(screen.getByTestId('toast-icon').className).toContain('bg-red-600');
  });

  it('보였다가 2.6초 뒤 사라진다', () => {
    const { result } = renderHook(() => useSaveToast());
    act(() => result.current.show(saved));
    expect(result.current.toast).toEqual(saved);

    act(() => vi.advanceTimersByTime(2599));
    expect(result.current.toast).not.toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toast).toBeNull();
  });

  it('단추가 있으면 8초 보이고, 단추는 Tab 으로 닿지 않는다', () => {
    const run = vi.fn();
    const left: InboundToast = {
      kind: 'ok',
      detail: '면봉 12개',
      action: { label: '지금 선반에 넣기', run },
    };
    const { result } = renderHook(() => useSaveToast());
    act(() => result.current.show(left));
    act(() => vi.advanceTimersByTime(7999));
    expect(result.current.toast).toEqual(left);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toast).toBeNull();

    render(<SaveToast toast={left} />);
    const button = screen.getByRole('button', { name: '지금 선반에 넣기' });
    expect(button).not.toHaveFocus();
    expect(button).toHaveAttribute('tabindex', '-1');
    // 막혀 있어야 눌러도 단추로 커서가 옮겨 가지 않는다.
    expect(fireEvent.mouseDown(button)).toBe(false);

    fireEvent.click(button);
    expect(run).toHaveBeenCalledOnce();
  });

  it('다시 보이면 타이머가 새로 시작된다', () => {
    const { result } = renderHook(() => useSaveToast());
    act(() => result.current.show(saved));
    act(() => vi.advanceTimersByTime(1500));
    act(() => result.current.show(cancelled));
    act(() => vi.advanceTimersByTime(1500));
    expect(result.current.toast).toEqual(cancelled);

    act(() => vi.advanceTimersByTime(1099));
    expect(result.current.toast).toEqual(cancelled);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toast).toBeNull();
  });

  it('같은 알림을 다시 띄워도 움직임이 처음부터 돌고, 사라지기 직전에 내려간다', () => {
    const { result } = renderHook(() => useSaveToast());
    act(() => result.current.show(saved));
    const { rerender } = render(<SaveToast toast={result.current.toast} />);
    const first = card();
    expect(first).toHaveStyle({ animationDelay: '0ms, 2400ms' });

    rerender(<SaveToast toast={result.current.toast} />);
    expect(card()).toBe(first);

    act(() => result.current.show(saved));
    rerender(<SaveToast toast={result.current.toast} />);
    expect(card()).not.toBe(first);
  });

  it('언마운트하면 타이머를 정리한다', () => {
    const { result, unmount } = renderHook(() => useSaveToast());
    act(() => result.current.show(saved));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('inboundToastDetail', () => {
  it('하나면 이름과 개수, 여럿이면 첫 이름 외 N건', () => {
    expect(inboundToastDetail([{ name: '면봉', quantity: 12 }])).toBe(
      '면봉 12개'
    );
    expect(
      inboundToastDetail([
        { name: '면봉', quantity: 12 },
        { name: '이쑤시개', quantity: 3 },
        { name: '솜', quantity: 1 },
      ])
    ).toBe('면봉 외 2건');
    expect(inboundToastDetail([])).toBe('');
  });
});
