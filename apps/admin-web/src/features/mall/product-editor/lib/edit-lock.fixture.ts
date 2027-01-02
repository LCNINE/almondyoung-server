type Answer = (lock: Lock | null) => Promise<void>;

export function createFakeLocks() {
  const held = new Map<string, Promise<void>>();

  return {
    held,

    takeInOtherTab(name: string) {
      held.set(name, Promise.resolve());

      return () => {
        held.delete(name);
      };
    },

    request: jest.fn(
      async (name: string, _options: LockOptions, answer: Answer) => {
        await Promise.resolve();

        if (held.has(name)) {
          await answer(null);

          return;
        }

        const work = answer({ name, mode: 'exclusive' });
        held.set(name, work);

        try {
          await work;
        } finally {
          held.delete(name);
        }
      }
    ),
  };
}

export function installLocks(locks: object | undefined) {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}
