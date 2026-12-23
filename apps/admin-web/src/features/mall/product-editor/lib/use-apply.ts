'use client';

import { useRef, useState } from 'react';
import { products } from '@/lib/api/domains';
import { parseServerError } from '@/lib/api/server-error';
import {
  usePublishProductVersion,
  useRefreshProductVersion,
} from '@/lib/services/products/mutations';
import {
  formatVersionLifecycleError,
  type VersionLifecycleError,
} from '../../products-detail/components/version-lifecycle-actions/version-lifecycle-actions-model';
import {
  compareExtras,
  compareMembershipPurchase,
  compareStockFields,
  listChanges,
  type EditorChange,
  type VersionExtras,
} from '../model/editor-diff';
import type { EditorDraft } from '../model/editor-draft';
import { findActiveId } from '../model/editor-screen';
import { getRemaining } from '../model/remaining';
import { readChangedOptions } from './apply-refusals';
import { nullWhenDenied } from './load-editor';
import type { HeldStockPlan, LoadedEditor, RefusedEdits } from './save-plan';

export type ApplyStep =
  | { name: 'checking' }
  | { name: 'blocked' }
  | { name: 'failed' }
  | { name: 'same' }
  | { name: 'unchecked'; notes: string[] }
  | { name: 'confirm'; changes: EditorChange[]; notes: string[] }
  | { name: 'conflict' }
  | {
      name: 'refused';
      options: { label: string; changes: EditorChange[] }[];
    };

type Outcome = 'published' | 'conflict' | 'waiting';

type Input = {
  loaded: LoadedEditor;
  versionId: string;
  getVersionId: () => string;
  getDraft: () => EditorDraft;
  flush: () => Promise<void>;
  isUnsettled: () => boolean;
  planHeldStock: () => Promise<HeldStockPlan>;
  settleHeldStock: () => void;
  onApplied: () => void;
};

const NOT_SAVED = '저장하지 못해서 반영하지 않았어요. 다시 눌러 주세요.';
const NOT_READ = '바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.';
const NOT_PUBLISHED = '쇼핑몰에 반영되지 않았어요. 다시 눌러 주세요.';
const IN_DOUBT =
  '쇼핑몰에 반영됐는지 확인하지 못했어요. 다시 누르면 먼저 확인할게요.';
const HELD_CHANGED =
  '그 사이 재고 연결이나 판매 방식이 바뀐 옵션이 있어서 반영하지 않았어요. 다시 눌러 주세요.';

function toError(title: string): VersionLifecycleError {
  return { title, details: [] };
}

function readExtras(
  masterId: string,
  versionId: string
): Promise<VersionExtras | null> {
  return nullWhenDenied(
    Promise.all([
      products.versions.getAddons(masterId, versionId),
      products.pricing.versions.getQuantityDiscount(masterId, versionId),
      products.versions.getById(masterId, versionId),
    ]).then(([addons, discount, { purchaseConstraint }]) => ({
      addons,
      discount,
      requiresMembership: purchaseConstraint?.requiresMembership ?? false,
    }))
  );
}

function explainRefusal(
  error: unknown,
  rows: EditorDraft['rows']
): VersionLifecycleError {
  const changed = readChangedOptions(error, rows);

  if (changed) {
    return { title: HELD_CHANGED, details: changed };
  }

  const { status } = parseServerError(error);
  const isRefused =
    status !== null && status >= 400 && status < 500 && status !== 408;

  return isRefused
    ? formatVersionLifecycleError(error)
    : toError(NOT_PUBLISHED);
}

export function useApply({
  loaded,
  versionId,
  getVersionId,
  getDraft,
  flush,
  isUnsettled,
  planHeldStock,
  settleHeldStock,
  onApplied,
}: Input) {
  const { masterId } = loaded.version;
  const live = loaded.live ?? loaded;
  const liveId = live.version.id;
  const { mutateAsync: publish } = usePublishProductVersion();
  const refresh = useRefreshProductVersion();
  const [step, setStep] = useState<ApplyStep>({ name: 'checking' });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<VersionLifecycleError | null>(null);
  const [isInDoubt, setIsInDoubt] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const running = useRef(false);
  const refused = useRef<RefusedEdits[]>([]);

  async function runOnce(task: () => Promise<void>) {
    if (running.current) {
      return;
    }

    running.current = true;
    setBusy(true);
    setError(null);

    try {
      await task();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function fail(title: string) {
    setStep({ name: 'failed' });
    setError(toError(title));
  }

  async function check() {
    const isSaved = await flush().then(
      () => true,
      () => false
    );
    const draft = getDraft();
    const missing = getRemaining(draft, loaded).filter(
      (item) => item.missing > 0 && !item.unknown
    );

    if (isUnsettled() || missing.some((item) => item.required)) {
      setStep({ name: 'blocked' });

      return;
    }

    if (!isSaved) {
      fail(NOT_SAVED);

      return;
    }

    if (getVersionId() === liveId) {
      setStep({ name: 'same' });

      return;
    }

    let extras: (VersionExtras | null)[];

    try {
      extras = await Promise.all([
        readExtras(masterId, liveId),
        readExtras(masterId, getVersionId()),
      ]);
    } catch {
      fail(NOT_READ);

      return;
    }

    const [before, after] = extras;
    const unread = [
      live.rules && loaded.rules ? null : '가격',
      live.matchings && loaded.matchings ? null : '재고 연결과 판매 방식',
      before && after ? null : '추가 상품, 수량 할인, 멤버십 전용 구매',
    ].filter((name) => name !== null);
    const notes = unread.map(
      (name) => `볼 권한이 없어서 비교하지 못했어요: ${name}`
    );
    const changes = [
      ...listChanges(live, loaded, draft),
      ...(before && after ? compareExtras(before, after) : []),
    ];

    if (changes.length === 0) {
      setStep(
        notes.length > 0 ? { name: 'unchecked', notes } : { name: 'same' }
      );

      return;
    }

    setStep({
      name: 'confirm',
      changes: [
        ...changes,
        ...(before && after ? compareMembershipPurchase(before, after) : []),
      ],
      notes: [
        ...notes,
        ...(missing.some((item) => item.key === 'stock')
          ? ['재고를 연결하지 않은 옵션은 주문이 들어와도 출고할 수 없어요.']
          : []),
      ],
    });
  }

  async function readOutcome(): Promise<Outcome | null> {
    try {
      const activeId = findActiveId(
        await products.versions.listByMaster(masterId)
      );
      setIsInDoubt(false);

      if (activeId === getVersionId()) {
        refresh(masterId, activeId);

        return 'published';
      }

      return activeId === liveId ? 'waiting' : 'conflict';
    } catch {
      setIsInDoubt(true);
      setError(toError(IN_DOUBT));

      return null;
    }
  }

  async function publishOnce(): Promise<Outcome | null> {
    if (isInDoubt) {
      const outcome = await readOutcome();

      if (outcome !== 'waiting') {
        return outcome;
      }
    }

    let plan: HeldStockPlan;

    try {
      plan = await planHeldStock();
    } catch {
      setError(toError(NOT_READ));

      return null;
    }

    refused.current = plan.refused;

    try {
      await publish({
        masterId,
        versionId: getVersionId(),
        expectedActiveVersionId: liveId,
        heldStock: plan.changes,
      });

      return 'published';
    } catch (publishError) {
      const outcome = await readOutcome();

      if (outcome === 'waiting') {
        setError(explainRefusal(publishError, getDraft().rows));
      }

      return outcome;
    }
  }

  function finish() {
    setOpen(false);
    onApplied();
  }

  function showApplied() {
    settleHeldStock();

    const options = refused.current
      .map(({ row, current }) => ({
        label: row.label || '이 상품',
        changes: compareStockFields(current, row),
      }))
      .filter(({ changes }) => changes.length > 0);

    if (options.length > 0) {
      setStep({ name: 'refused', options });

      return;
    }

    finish();
  }

  async function sendWhilePublishing(task: () => Promise<void>) {
    setIsPublishing(true);

    try {
      await task();
    } finally {
      setIsPublishing(false);
    }
  }

  return {
    open,
    busy,
    error,
    step,
    isInDoubt,
    isPublishing,
    hasDraft: versionId !== liveId,
    show: () => {
      setOpen(true);

      if (isInDoubt) {
        return;
      }

      setStep({ name: 'checking' });
      void runOnce(check);
    },
    close: () => {
      if (running.current) {
        return;
      }

      if (step.name === 'refused') {
        finish();

        return;
      }

      setOpen(false);
    },
    confirm: () =>
      void runOnce(() =>
        sendWhilePublishing(async () => {
          const outcome = await publishOnce();

          if (outcome === 'conflict') {
            setStep({ name: 'conflict' });
          }

          if (outcome === 'published') {
            showApplied();
          }
        })
      ),
  };
}

export type Apply = ReturnType<typeof useApply>;
