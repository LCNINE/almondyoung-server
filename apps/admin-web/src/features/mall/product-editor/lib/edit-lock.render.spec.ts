/**
 * @jest-environment jsdom
 */
import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { useEditLock } from './edit-lock';
import { createFakeLocks, installLocks } from './edit-lock.fixture';
import { trackWrite } from './open-writes';

const NAME = 'product-editor:m-1';

let locks: ReturnType<typeof createFakeLocks>;

const settle = () => act(async () => new Promise((done) => setTimeout(done)));

function open(isStrict = false, isNeeded = true) {
  return renderHook(
    (props: { isNeeded: boolean }) => useEditLock('m-1', props.isNeeded),
    {
      initialProps: { isNeeded },
      wrapper: isStrict ? StrictMode : undefined,
    }
  );
}

beforeEach(() => {
  locks = createFakeLocks();
  installLocks(locks);
});

afterEach(async () => {
  await settle();
  installLocks(undefined);
});

describe('useEditLock', () => {
  it('답을 받기 전에는 기다리고, 잡으면 여는 동안 들고 있는다', async () => {
    const { result, unmount } = open();
    expect(result.current).toBe('waiting');

    await settle();
    expect(result.current).toBe('held');
    expect(locks.held.has(NAME)).toBe(true);
    expect(locks.request).toHaveBeenCalledWith(
      NAME,
      { ifAvailable: true },
      expect.any(Function)
    );

    unmount();
    await settle();
    expect(locks.held.has(NAME)).toBe(false);
  });

  it('다른 탭이 들고 있으면 빼앗지 않고, 다시 열면 그때 다시 묻는다', async () => {
    const release = locks.takeInOtherTab(NAME);
    const first = open();
    await settle();
    expect(first.result.current).toBe('taken');
    expect(locks.held.has(NAME)).toBe(true);

    release();
    first.unmount();
    const second = open();
    await settle();
    expect(second.result.current).toBe('held');
    second.unmount();
  });

  it('두 번 붙는 화면에서도 자기 자신에게 막히지 않고, 닫으면 풀린다', async () => {
    const { result, unmount } = open(true);
    await settle();
    expect(result.current).toBe('held');

    unmount();
    await settle();
    expect(locks.held.size).toBe(0);
  });

  it('같은 탭에서 곧바로 다시 열면 앞의 잠금이 풀린 뒤에 잡는다', async () => {
    const first = open();
    await settle();
    first.unmount();
    const second = open();
    await settle();

    expect(second.result.current).toBe('held');
    second.unmount();
  });

  it('스스로 다시 여는 동안에는 놓지 않아 다른 탭이 끼어들지 못한다', async () => {
    let finish: () => void = () => undefined;
    const first = open();
    await settle();
    void trackWrite(
      'm-1',
      () => undefined,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    first.unmount();
    const skipped = open();
    skipped.unmount();
    const last = open();
    await settle();
    expect(last.result.current).toBe('waiting');

    finish();
    await settle();
    expect(last.result.current).toBe('held');
    expect(locks.request).toHaveBeenCalledTimes(1);

    last.unmount();
    await settle();
    expect(locks.held.size).toBe(0);
    expect(locks.request).toHaveBeenCalledTimes(1);
  });

  it('나갈 때 보내던 저장이 끝난 뒤에 푼다', async () => {
    let finish: () => void = () => undefined;
    const { unmount } = open();
    await settle();
    void trackWrite(
      'm-1',
      () => undefined,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    unmount();
    await settle();
    expect(locks.held.has(NAME)).toBe(true);

    finish();
    await settle();
    expect(locks.held.has(NAME)).toBe(false);
  });

  it('나간 뒤 이 상품의 마지막이었던 것만 목록에서 뺀다', async () => {
    const forget = jest.spyOn(Map.prototype, 'delete');
    const first = open();
    await settle();
    const second = open();
    first.unmount();
    await settle();
    expect(forget).not.toHaveBeenCalledWith('m-1');

    second.unmount();
    await settle();
    expect(forget).toHaveBeenCalledWith('m-1');
    forget.mockRestore();
  });

  it('편집 화면을 쓰지 않게 되면 푼다', async () => {
    const { rerender } = open();
    await settle();
    rerender({ isNeeded: false });
    await settle();

    expect(locks.held.size).toBe(0);
  });

  it('잠금이 없는 브라우저에서는 없는 것처럼 연다', () => {
    installLocks(undefined);

    expect(open().result.current).toBe('held');
  });

  it('잠금 요청이 실패하면 없는 것처럼 연다', async () => {
    locks.request.mockRejectedValue(new Error('SecurityError'));
    const { result } = open();
    await settle();

    expect(result.current).toBe('held');
  });
});
