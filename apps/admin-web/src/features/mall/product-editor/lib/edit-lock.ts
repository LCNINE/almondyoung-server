'use client';

import { useEffect, useState } from 'react';
import { waitForWrites } from './open-writes';

export type EditLock = 'waiting' | 'held' | 'taken';

const ownLocks = new Map<string, Promise<void>>();

function hasLocks(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.locks);
}

function holdLock(
  masterId: string,
  onAnswer: (lock: EditLock) => void
): () => void {
  const previous = ownLocks.get(masterId);
  let isLeft = false;
  let leave: () => void = () => undefined;
  const left = new Promise<void>((resolve) => {
    leave = resolve;
  });

  async function request() {
    await previous;

    if (isLeft) {
      return;
    }

    await navigator.locks.request(
      `product-editor:${masterId}`,
      { ifAvailable: true },
      async (lock) => {
        if (isLeft) {
          return;
        }

        onAnswer(lock ? 'held' : 'taken');

        if (lock) {
          await left;
          await waitForWrites(masterId);
        }
      }
    );
  }

  ownLocks.set(
    masterId,
    request().catch(() => {
      if (!isLeft) {
        onAnswer('held');
      }
    })
  );

  return () => {
    isLeft = true;
    leave();
  };
}

export function useEditLock(masterId: string, isNeeded: boolean): EditLock {
  const [lock, setLock] = useState<EditLock>(() =>
    hasLocks() ? 'waiting' : 'held'
  );

  useEffect(
    () => (isNeeded && hasLocks() ? holdLock(masterId, setLock) : undefined),
    [masterId, isNeeded]
  );

  return lock;
}
