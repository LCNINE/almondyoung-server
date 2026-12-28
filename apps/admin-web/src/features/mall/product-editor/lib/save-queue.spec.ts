import { createSaveQueue } from './save-queue';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });

  return { promise, resolve, reject };
}

const settle = () => jest.advanceTimersByTimeAsync(0);

describe('createSaveQueue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('800ms 안의 변경 세 번은 한 번만 저장한다', async () => {
    const save = jest.fn(async () => undefined);
    const queue = createSaveQueue(save);

    queue.schedule();
    await jest.advanceTimersByTimeAsync(300);
    queue.schedule();
    await jest.advanceTimersByTimeAsync(300);
    queue.schedule();
    await jest.advanceTimersByTimeAsync(799);
    expect(save).not.toHaveBeenCalled();
    expect(queue.getState()).toBe('saving');

    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(queue.getState()).toBe('saved');
  });

  it('저장 중에 고치면 겹치지 않고 끝난 뒤 최신 값으로 한 번 더 저장한다', async () => {
    let value = 'a';
    const sent: string[] = [];
    const first = deferred();
    const queue = createSaveQueue(async () => {
      sent.push(value);

      if (sent.length === 1) {
        await first.promise;
      }
    });

    queue.schedule();
    await jest.advanceTimersByTimeAsync(800);
    value = 'b';
    queue.schedule();
    value = 'c';
    queue.schedule();
    await jest.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(['a']);

    first.resolve();
    await settle();
    expect(queue.getState()).toBe('saving');

    await jest.advanceTimersByTimeAsync(800);
    expect(sent).toEqual(['a', 'c']);
    expect(queue.getState()).toBe('saved');
  });

  it('실패하면 error 이고 flush 로 다시 저장한다', async () => {
    const save = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('fail'))
      .mockResolvedValue(undefined);
    const queue = createSaveQueue(save);

    queue.schedule();
    await jest.advanceTimersByTimeAsync(800);
    expect(queue.getState()).toBe('error');

    await jest.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);

    await queue.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(queue.getState()).toBe('saved');
  });

  it('저장 중에 고친 값이 있어도 실패를 알리고, 다음 변경이나 flush 때 최신 값으로 저장한다', async () => {
    let value = 'a';
    const sent: string[] = [];
    const runs = [deferred(), deferred()];
    const queue = createSaveQueue(async () => {
      sent.push(value);
      await runs[sent.length - 1]?.promise;
    });

    queue.schedule();
    await jest.advanceTimersByTimeAsync(800);
    value = 'b';
    queue.schedule();
    runs[0].reject(new Error('fail'));
    await settle();
    expect(queue.getState()).toBe('error');

    await jest.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(['a']);
    expect(queue.getState()).toBe('error');

    value = 'c';
    queue.schedule();
    expect(queue.getState()).toBe('saving');
    await jest.advanceTimersByTimeAsync(800);
    expect(sent).toEqual(['a', 'c']);

    value = 'd';
    queue.schedule();
    runs[1].reject(new Error('fail'));
    await settle();
    await queue.flush();
    expect(sent).toEqual(['a', 'c', 'd']);
    expect(queue.getState()).toBe('saved');
  });

  it('flush 는 기다리지 않고 저장하고, 저장 중에 고친 값까지 끝나야 풀린다', async () => {
    const runs = [deferred(), deferred()];
    let count = 0;
    const save = jest.fn(() => runs[count++].promise);
    const queue = createSaveQueue(save);
    const done = jest.fn();

    queue.schedule();
    void queue.flush().then(done);
    expect(save).toHaveBeenCalledTimes(1);

    queue.schedule();
    runs[0].resolve();
    await settle();
    expect(save).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();

    runs[1].resolve();
    await settle();
    expect(done).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flush 는 저장이 실패하면 거절된다', async () => {
    const queue = createSaveQueue(() => Promise.reject(new Error('fail')));

    queue.schedule();

    await expect(queue.flush()).rejects.toThrow('fail');
    expect(queue.getState()).toBe('error');
  });

  it('저장할 것이 없으면 flush 는 보내지 않는다', async () => {
    const save = jest.fn(async () => undefined);
    const queue = createSaveQueue(save);

    await queue.flush();

    expect(save).not.toHaveBeenCalled();
    expect(queue.getState()).toBe('idle');
  });

  it('상태가 바뀔 때만 알리고 구독을 끊으면 알리지 않는다', async () => {
    const queue = createSaveQueue(async () => undefined);
    const listener = jest.fn();
    const unsubscribe = queue.subscribe(listener);

    queue.schedule();
    queue.schedule();
    expect(listener).toHaveBeenCalledTimes(1);

    await queue.flush();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    queue.schedule();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('runAlone', () => {
  function deferred() {
    let resolve = () => {};
    let reject = (_: Error) => {};
    const promise = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });

    return { promise, resolve, reject };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('밀린 저장을 끝낸 뒤 시작하고, 도는 동안 예약된 저장은 끝난 뒤에 보낸다', async () => {
    const log: string[] = [];
    const queue = createSaveQueue(async () => {
      log.push('save');
    });
    const gate = deferred();
    queue.schedule();
    const job = queue.runAlone(async () => {
      log.push('start');
      await gate.promise;
      log.push('end');

      return 7;
    });
    await jest.advanceTimersByTimeAsync(0);
    queue.schedule();
    const flushed = queue.flush();
    await jest.advanceTimersByTimeAsync(5000);

    expect(log).toEqual(['save', 'start']);

    gate.resolve();

    await expect(job).resolves.toBe(7);
    await flushed;
    expect(log).toEqual(['save', 'start', 'end', 'save']);
  });

  it('실패해도 저장이 막히지 않는다', async () => {
    const save = jest.fn(async () => {});
    const queue = createSaveQueue(save);
    const gate = deferred();
    const job = queue.runAlone(() => gate.promise);
    await jest.advanceTimersByTimeAsync(0);
    queue.schedule();
    gate.reject(new Error('timeout'));

    await expect(job).rejects.toThrow('timeout');
    await jest.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('밀린 저장이 실패하면 시작하지 않는다', async () => {
    const task = jest.fn(async () => {});
    const queue = createSaveQueue(async () => {
      throw new Error('offline');
    });
    queue.schedule();

    await expect(queue.runAlone(task)).rejects.toThrow('offline');
    expect(task).not.toHaveBeenCalled();
  });

  it('둘을 한꺼번에 부르면 하나씩 돈다', async () => {
    let active = 0;
    let most = 0;
    const queue = createSaveQueue(async () => {});
    const task = async () => {
      active += 1;
      most = Math.max(most, active);
      await jest.advanceTimersByTimeAsync(10);
      active -= 1;
    };
    await Promise.all([queue.runAlone(task), queue.runAlone(task)]);

    expect(most).toBe(1);
  });
});

describe('close', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('기다리던 저장을 보내지 않고, 그 뒤의 변경과 flush 도 보내지 않는다', async () => {
    const save = jest.fn(async () => {});
    const task = jest.fn();
    const queue = createSaveQueue(save);
    queue.schedule();
    queue.close();
    await jest.advanceTimersByTimeAsync(5000);
    queue.schedule();
    await jest.advanceTimersByTimeAsync(5000);

    await expect(queue.flush()).rejects.toThrow();
    await expect(queue.runAlone(async () => task())).rejects.toThrow();
    await queue.runBetween(task);
    expect(save).not.toHaveBeenCalled();
    expect(task).not.toHaveBeenCalled();
  });

  it('이미 보낸 저장은 끝나지만 그 사이 고친 값은 이어서 보내지 않는다', async () => {
    const gate = deferred();
    const save = jest.fn(() => gate.promise);
    const queue = createSaveQueue(save);
    queue.schedule();
    await jest.advanceTimersByTimeAsync(800);
    queue.schedule();
    queue.close();
    gate.resolve();
    await jest.advanceTimersByTimeAsync(5000);

    expect(save).toHaveBeenCalledTimes(1);
  });

  it('다시 열면 기다리던 저장을 이어서 보낸다', async () => {
    const save = jest.fn(async () => {});
    const queue = createSaveQueue(save);
    queue.schedule();
    queue.close();
    queue.open();
    await jest.advanceTimersByTimeAsync(800);

    expect(save).toHaveBeenCalledTimes(1);
  });
});
