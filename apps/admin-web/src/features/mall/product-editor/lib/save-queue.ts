import { WriteBlocked } from './open-writes';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export type SaveQueue = {
  schedule: () => void;
  flush: () => Promise<void>;
  open: () => void;
  close: () => void;
  assertOpen: () => void;
  runBetween: (task: () => void) => Promise<void>;
  runAlone: <T>(task: () => Promise<T>) => Promise<T>;
  getState: () => SaveState;
  subscribe: (listener: () => void) => () => void;
};

export function createSaveQueue(
  save: () => Promise<void>,
  delayMs = 800
): SaveQueue {
  const listeners = new Set<() => void>();
  let state: SaveState = 'idle';
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let isClosed = false;

  function setState(next: SaveState) {
    if (state === next) {
      return;
    }

    state = next;
    listeners.forEach((listener) => listener());
  }

  function assertOpen() {
    if (isClosed) {
      throw new WriteBlocked('편집 화면을 나가서 저장하지 않았어요.');
    }
  }

  function startTimer() {
    clearTimeout(timer);

    if (isClosed) {
      return;
    }

    timer = setTimeout(() => {
      run().catch(() => undefined);
    }, delayMs);
  }

  function finish(result: 'saved' | 'error') {
    running = null;

    if (pending && result === 'saved') {
      startTimer();
    } else {
      setState(result);
    }
  }

  async function saveOnce() {
    clearTimeout(timer);
    pending = false;
    setState('saving');

    try {
      await save();
    } catch (error) {
      finish('error');
      throw error;
    }

    finish('saved');
  }

  function run(): Promise<void> {
    running ??= saveOnce();

    return running;
  }

  function hasWork(): boolean {
    return running !== null || pending || state === 'error';
  }

  function release() {
    running = null;

    if (pending) {
      startTimer();
    }
  }

  function schedule() {
    if (isClosed) {
      return;
    }

    pending = true;
    setState('saving');

    if (!running) {
      startTimer();
    }
  }

  return {
    schedule,
    assertOpen,

    async flush() {
      assertOpen();

      while (hasWork()) {
        await run();
        assertOpen();
      }
    },

    async runBetween(task) {
      while (running) {
        await running.catch(() => undefined);
      }

      if (isClosed) {
        return;
      }

      task();
      schedule();
    },

    async runAlone(task) {
      assertOpen();

      while (hasWork()) {
        await run();
        assertOpen();
      }

      const job = task();
      running = job.then(release, release);

      return job;
    },

    open() {
      isClosed = false;

      if (pending && !running) {
        startTimer();
      }
    },

    close() {
      isClosed = true;
      clearTimeout(timer);
    },

    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
