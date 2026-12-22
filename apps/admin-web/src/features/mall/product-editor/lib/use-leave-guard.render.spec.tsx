/** @jest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LeaveDialog } from '../components/leave-dialog';
import { useLeaveGuard } from './use-leave-guard';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

let blocked = false;

function Page() {
  const guard = useLeaveGuard(() => blocked);

  return (
    <>
      <a href="/orders?tab=1">주문</a>
      <a href="/orders" target="_blank">
        새 창
      </a>
      <LeaveDialog guard={guard} />
    </>
  );
}

function unload() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

beforeEach(() => {
  blocked = false;
  mockPush.mockReset();
  render(<Page />);
});

afterEach(cleanup);

describe('useLeaveGuard', () => {
  it('저장 못 한 내용이 있을 때만 창 닫기를 막는다', () => {
    expect(unload()).toBe(false);

    blocked = true;

    expect(unload()).toBe(true);
  });

  it('링크를 누르면 묻고, 나가기를 눌러야 옮겨 간다', () => {
    blocked = true;

    expect(fireEvent.click(screen.getByText('주문'))).toBe(false);
    expect(screen.getByText('아직 저장하지 못한 내용이 있어요')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('나가기'));

    expect(mockPush).toHaveBeenCalledWith('/orders?tab=1');
  });

  it('계속 쓰기를 누르면 남는다', () => {
    blocked = true;
    fireEvent.click(screen.getByText('주문'));
    fireEvent.click(screen.getByText('계속 쓰기'));

    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByText('나가기')).toBeNull();
  });

  it('새 창 링크와 저장된 상태에서는 묻지 않는다', () => {
    blocked = true;
    fireEvent.click(screen.getByText('새 창'));

    expect(screen.queryByText('나가기')).toBeNull();
  });
});
