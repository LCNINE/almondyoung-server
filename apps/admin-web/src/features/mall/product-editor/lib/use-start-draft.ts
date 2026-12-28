'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { parseServerError } from '@/lib/api/server-error';
import {
  useCopyMaster,
  useCreateMaster,
} from '@/lib/services/products/mutations';
import { buildDraftEditPath } from '../../my-drafts/lib/draft-edit-path';
import type { EditorSeed } from '../model/start-seed';
import { takeEditLock } from './edit-lock';
import { putSeed, takeSeed } from './seed-store';
import { useLeaveGuard } from './use-leave-guard';

type Draft = { id: string; masterId: string };
type Work = 'create' | 'copy';
type Phase = {
  status: 'idle' | 'running' | 'failed' | 'done';
  error: string | null;
};

const IDLE: Phase = { status: 'idle', error: null };

const FAILURES: Record<Work, string> = {
  create: '상품을 만들지 못했어요.',
  copy: '상품을 복사하지 못했어요.',
};

function explainFailure(work: Work, error: unknown): string {
  const { status, message } = parseServerError(error, '');
  const isRefused = status !== null && status >= 400 && status < 500;

  return isRefused && message
    ? `${FAILURES[work]} ${message}`
    : `${FAILURES[work]} 작성중인 상품에 이미 생겼을 수도 있으니 확인해 주세요.`;
}

export function useStartDraft(hasWork: boolean) {
  const router = useRouter();
  const { mutateAsync: createMaster } = useCreateMaster();
  const { mutateAsync: copyMaster } = useCopyMaster();
  const [phases, setPhases] = useState<Record<Work, Phase>>({
    create: IDLE,
    copy: IDLE,
  });
  const [isLocked, setIsLocked] = useState(false);
  const isCopying = phases.copy.status === 'running';
  const guard = useLeaveGuard(hasWork || isCopying, '/mall/products-list');
  const latest = useRef({ guard, router });
  const running = useRef(false);
  const hasTried = useRef(false);
  const draft = useRef<Draft | null>(null);
  const goal = useRef<(() => EditorSeed | null) | null>(null);
  const isPassing = useRef(false);
  const openedId = useRef<string | null>(null);
  const isLeaving = useRef(false);
  const isMounted = useRef(false);
  const leaveLock = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    latest.current = { guard, router };
  });

  useEffect(() => {
    isMounted.current = true;

    return () => {
      isMounted.current = false;
      leaveLock.current();
    };
  }, []);

  function readMove() {
    const isHeld =
      running.current ||
      openedId.current !== null ||
      isLeaving.current ||
      latest.current.guard.asking;

    return !isHeld && draft.current && goal.current
      ? { target: draft.current, readSeed: goal.current }
      : null;
  }

  function tryOpen() {
    if (isPassing.current || !readMove()) {
      return;
    }

    isPassing.current = true;
    latest.current.guard.pass(() => {
      isPassing.current = false;
      const move = readMove();

      if (!move) {
        return false;
      }

      const { target, readSeed } = move;
      const seed = readSeed();

      if (seed) {
        putSeed(target.id, seed);
      }

      openedId.current = target.id;
      setIsLocked(true);
      latest.current.router.replace(
        buildDraftEditPath(target.masterId, target.id)
      );

      return true;
    });
  }

  useEffect(tryOpen, [guard.asking, phases]);

  async function run(work: Work, request: () => Promise<Draft>) {
    if (running.current) {
      return;
    }

    const settle = (phase: Phase) =>
      setPhases((current) => ({ ...current, [work]: phase }));

    running.current = true;
    settle({ status: 'running', error: null });

    try {
      const { id, masterId } = await request();

      if (!id || !masterId) {
        throw new Error('created product has no id');
      }

      if (!isMounted.current) {
        return;
      }

      const { answered, leave } = takeEditLock(masterId);
      leaveLock.current();
      leaveLock.current = leave;
      await answered;

      draft.current = { id, masterId };
      running.current = false;
      settle({ status: 'done', error: null });
    } catch (error) {
      goal.current = null;
      running.current = false;
      setIsLocked(false);
      settle({ status: 'failed', error: explainFailure(work, error) });
    }
  }

  function create() {
    if (!draft.current) {
      hasTried.current = true;
      void run('create', createMaster);
    }
  }

  function openWith(readSeed: () => EditorSeed) {
    goal.current = readSeed;
    tryOpen();
  }

  return {
    creating: phases.create,
    copying: phases.copy,
    isCopying,
    isLocked,
    guard: {
      ...guard,
      leave: () => {
        isLeaving.current = true;

        if (openedId.current) {
          takeSeed(openedId.current);
        }

        guard.leave();
      },
    },
    create,
    createOnce: () => {
      if (!hasTried.current) {
        create();
      }
    },
    copy: (source: { masterId: string; versionId: string }) => {
      if (running.current || openedId.current) {
        return;
      }

      setIsLocked(true);
      goal.current = () => null;
      void run('copy', () => copyMaster(source));
    },
    confirm: (seed: EditorSeed) => {
      setIsLocked(true);
      create();
      openWith(() => seed);
    },
    openWith,
    hold: () => {
      goal.current = null;
    },
    keep: (seed: EditorSeed) => {
      if (openedId.current && !isLeaving.current) {
        putSeed(openedId.current, seed);
      }
    },
  };
}

export type StartDraft = ReturnType<typeof useStartDraft>;
