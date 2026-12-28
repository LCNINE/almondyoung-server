'use client';

import { useEffect, useState } from 'react';
import { waitForWrites } from './open-writes';

export type EditLock = 'waiting' | 'held' | 'taken';

type Holder = {
  answer: (lock: EditLock) => void;
  left: Promise<void>;
  isLeft: boolean;
};

const ownLocks = new Map<string, Promise<void>>();
const latestHolders = new Map<string, Holder>();

function hasLocks(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.locks);
}

async function keepWhileHeld(masterId: string, first: Holder) {
  let holder: Holder | undefined = first;

  while (holder && !holder.isLeft) {
    holder.answer('held');
    await holder.left;
    await waitForWrites(masterId);
    holder = latestHolders.get(masterId);
  }
}

function holdLock(
  masterId: string,
  onAnswer: (lock: EditLock) => void
): () => void {
  const previous = ownLocks.get(masterId);
  let leave: () => void = () => undefined;
  const holder: Holder = {
    answer: onAnswer,
    left: new Promise<void>((resolve) => {
      leave = resolve;
    }),
    isLeft: false,
  };
  latestHolders.set(masterId, holder);

  async function request() {
    await previous;

    if (holder.isLeft) {
      return;
    }

    await navigator.locks.request(
      `product-editor:${masterId}`,
      { ifAvailable: true },
      async (lock) => {
        if (lock) {
          await keepWhileHeld(masterId, holder);
        } else if (!holder.isLeft) {
          onAnswer('taken');
        }
      }
    );
  }

  ownLocks.set(
    masterId,
    request().catch(() => {
      if (!holder.isLeft) {
        onAnswer('held');
      }
    })
  );

  return () => {
    holder.isLeft = true;
    leave();

    if (latestHolders.get(masterId) === holder) {
      latestHolders.delete(masterId);
    }
  };
}

export function takeEditLock(masterId: string): {
  answered: Promise<void>;
  leave: () => void;
} {
  if (!hasLocks()) {
    return { answered: Promise.resolve(), leave: () => undefined };
  }

  let leave: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => {
    leave = holdLock(masterId, () => resolve());
  });

  return { answered, leave };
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
