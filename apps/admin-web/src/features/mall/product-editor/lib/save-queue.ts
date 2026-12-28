export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export type SaveQueue = {
  schedule: () => void;
  flush: () => Promise<void>;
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

  function setState(next: SaveState) {
    if (state === next) {
      return;
    }

    state = next;
    listeners.forEach((listener) => listener());
  }

  function startTimer() {
    clearTimeout(timer);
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
    pending = true;
    setState('saving');

    if (!running) {
      startTimer();
    }
  }

  return {
    schedule,

    async flush() {
      while (hasWork()) {
        await run();
      }
    },

    async runBetween(task) {
      while (running) {
        await running.catch(() => undefined);
      }

      task();
      schedule();
    },

    async runAlone(task) {
      while (hasWork()) {
        await run();
      }

      const job = task();
      running = job.then(release, release);

      return job;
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
