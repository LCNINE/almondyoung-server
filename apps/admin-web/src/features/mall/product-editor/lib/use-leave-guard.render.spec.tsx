/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { guardedNavigate } from '@/lib/navigation-guard';
import { LeaveDialog } from '../components/leave-dialog';
import { useLeaveGuard } from './use-leave-guard';

const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

const TITLE = '아직 저장하지 못한 내용이 있어요';

function Page({
  blocked,
  onPass,
}: {
  blocked: boolean;
  onPass?: () => boolean;
}) {
  const guard = useLeaveGuard(blocked, '/list');

  return (
    <>
      <a href="/orders?tab=1">주문</a>
      <a href="/orders" target="_blank">
        새 창
      </a>
      <button onClick={() => onPass && guard.pass(onPass)}>바로 옮기기</button>
      <LeaveDialog guard={guard} />
    </>
  );
}

function unload() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

async function goBack() {
  await act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true })
    );
    window.history.back();
    await moved;
  });
}

beforeEach(() => {
  mockPush.mockReset();
  mockReplace.mockReset();
  window.history.pushState({}, '', '/before');
  window.history.pushState({}, '', '/editor');
});

afterEach(cleanup);

describe('useLeaveGuard', () => {
  it('저장 못 한 내용이 있을 때만 창 닫기를 막는다', () => {
    const { rerender } = render(<Page blocked={false} />);

    expect(unload()).toBe(false);

    rerender(<Page blocked />);

    expect(unload()).toBe(true);
  });

  it('링크를 누르면 묻고, 나가기를 눌러야 옮겨 간다', () => {
    render(<Page blocked />);

    expect(fireEvent.click(screen.getByText('주문'))).toBe(false);
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('나가기'));

    expect(mockReplace).toHaveBeenCalledWith('/orders?tab=1');
    expect(unload()).toBe(false);
  });

  it('계속 쓰기를 누르면 남는다', () => {
    render(<Page blocked />);
    fireEvent.click(screen.getByText('주문'));
    fireEvent.click(screen.getByText('계속 쓰기'));

    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByText('나가기')).toBeNull();
    expect(unload()).toBe(true);
  });

  it('새 창 링크는 묻지 않는다', () => {
    render(<Page blocked />);
    fireEvent.click(screen.getByText('새 창'));

    expect(screen.queryByText('나가기')).toBeNull();
  });

  it('메뉴처럼 코드로 옮겨 가는 곳도 저장 못 한 내용이 있을 때만 묻는다', () => {
    const go = jest.fn();
    const { rerender, unmount } = render(<Page blocked />);

    act(() => guardedNavigate(go));

    expect(go).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('나가기'));

    expect(go).toHaveBeenCalledTimes(1);

    rerender(<Page blocked={false} />);
    act(() => guardedNavigate(go));

    expect(go).toHaveBeenCalledTimes(2);

    unmount();
    guardedNavigate(go);

    expect(go).toHaveBeenCalledTimes(3);
  });

  it('뒤로 가기는 계속 쓰기면 남고, 나가기면 앞 화면으로 간다', async () => {
    render(<Page blocked />);
    await goBack();

    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(window.location.pathname).toBe('/editor');

    fireEvent.click(screen.getByText('계속 쓰기'));
    await goBack();

    expect(window.location.pathname).toBe('/editor');

    fireEvent.click(screen.getByText('나가기'));

    await waitFor(() => expect(window.location.pathname).toBe('/before'));
  });

  it('바로 옮기는 동안에도 창 닫기와 다른 이동은 막는다', async () => {
    const onPass = jest.fn(() => true);
    render(<Page blocked onPass={onPass} />);
    fireEvent.click(screen.getByText('바로 옮기기'));

    expect(unload()).toBe(true);
    await waitFor(() => expect(onPass).toHaveBeenCalledTimes(1));
    expect(unload()).toBe(true);
    expect(screen.queryByText(TITLE)).toBeNull();

    fireEvent.click(screen.getByText('주문'));
    expect(screen.getByText(TITLE)).toBeTruthy();
  });

  it('바로 옮기려다 그만두면 뒤로 가기를 다시 막는다', async () => {
    const onPass = jest.fn(() => false);
    render(<Page blocked onPass={onPass} />);
    fireEvent.click(screen.getByText('바로 옮기기'));
    await waitFor(() => expect(onPass).toHaveBeenCalledTimes(1));
    await goBack();

    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(window.location.pathname).toBe('/editor');
  });

  it('화면이 사라지면 기다리던 이동을 하지 않는다', async () => {
    const onPass = jest.fn(() => true);
    const { unmount } = render(<Page blocked onPass={onPass} />);
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true })
    );
    fireEvent.click(screen.getByText('바로 옮기기'));
    unmount();
    await moved;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onPass).not.toHaveBeenCalled();
  });

  it('저장이 끝난 뒤에는 뒤로 가기 한 번에 묻지 않고 나간다', async () => {
    const { rerender } = render(<Page blocked />);
    const { length } = window.history;

    rerender(<Page blocked={false} />);
    rerender(<Page blocked />);
    rerender(<Page blocked={false} />);

    expect(window.history.length).toBe(length);

    await goBack();

    await waitFor(() => expect(window.location.pathname).toBe('/before'));
    expect(screen.queryByText('나가기')).toBeNull();
  });
});
