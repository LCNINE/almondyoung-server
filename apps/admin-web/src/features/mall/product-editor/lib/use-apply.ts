'use client';

import { useRef, useState } from 'react';
import { products } from '@/lib/api/domains';
import { parseServerError } from '@/lib/api/server-error';
import { usePublishProductVersion } from '@/lib/services/products/mutations';
import type { HeldStockChangeDto } from '@/lib/types/dto/matching';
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
import { getRemaining } from '../model/remaining';
import { readNamedOptions } from './apply-refusals';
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
  | { name: 'changed'; options: { label: string; changes: EditorChange[] }[] }
  | {
      name: 'refused';
      options: { label: string; changes: EditorChange[] }[];
    };

type Outcome = 'published' | 'conflict' | 'waiting' | 'partial';

type PublishRequest = { versionId: string; heldStock: HeldStockChangeDto[] };

const PLAN_ATTEMPTS = 2;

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
const IN_DOUBT =
  '쇼핑몰에 반영됐는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.';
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

function isRefused(error: unknown): boolean {
  const { status } = parseServerError(error);

  return status !== null && status >= 400 && status < 500 && status !== 408;
}

function explainRefusal(
  error: unknown,
  rows: EditorDraft['rows']
): VersionLifecycleError {
  const changed =
    parseServerError(error).code === 'HELD_STOCK_CHANGED'
      ? readNamedOptions(error, rows)
      : null;

  return changed
    ? { title: HELD_CHANGED, details: changed }
    : formatVersionLifecycleError(error);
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
  const [step, setStep] = useState<ApplyStep>({ name: 'checking' });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<VersionLifecycleError | null>(null);
  const [isInDoubt, setIsInDoubt] = useState(false);
  const [isPartial, setIsPartial] = useState(false);
  const pending = useRef<PublishRequest | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const running = useRef(false);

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

  function listOptions(edits: RefusedEdits[]) {
    return edits
      .map(({ row, current }) => ({
        label: row.label || '이 상품',
        changes: compareStockFields(current, row),
      }))
      .filter(({ changes }) => changes.length > 0);
  }

  async function planRequest(): Promise<PublishRequest | null> {
    for (let attempt = 0; attempt < PLAN_ATTEMPTS; attempt += 1) {
      let plan: HeldStockPlan;

      try {
        plan = await planHeldStock();
      } catch {
        break;
      }

      if (plan.refused.length === 0) {
        return { versionId: getVersionId(), heldStock: plan.changes };
      }

      const changed = listOptions(plan.refused);

      if (changed.length > 0) {
        setStep({ name: 'changed', options: changed });

        return null;
      }
    }

    setError(toError(NOT_READ));

    return null;
  }

  async function send(request: PublishRequest): Promise<Outcome | null> {
    try {
      await publish({
        masterId,
        versionId: request.versionId,
        expectedActiveVersionId: liveId,
        heldStock: request.heldStock,
      });
    } catch (publishError) {
      if (!isRefused(publishError)) {
        pending.current = request;
        setIsInDoubt(true);
        setError(toError(IN_DOUBT));

        return null;
      }

      pending.current = null;
      setIsInDoubt(false);

      return readRefusal(publishError);
    }

    pending.current = null;
    setIsInDoubt(false);

    return 'published';
  }

  function readRefusal(publishError: unknown): Outcome {
    const { code } = parseServerError(publishError);
    const { rows } = getDraft();

    if (code === 'ACTIVE_VERSION_CHANGED') {
      return 'conflict';
    }

    if (code === 'HELD_STOCK_NOT_APPLIED') {
      setIsPartial(true);
      setStep({
        name: 'refused',
        options: (readNamedOptions(publishError, rows) ?? []).map((label) => ({
          label,
          changes: [],
        })),
      });

      return 'partial';
    }

    setError(explainRefusal(publishError, rows));

    return 'waiting';
  }

  async function publishOnce(): Promise<Outcome | null> {
    const request = pending.current ?? (await planRequest());

    return request && send(request);
  }

  function showApplied() {
    settleHeldStock();
    setOpen(false);
    onApplied();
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
    isPartial,
    isPublishing,
    hasDraft: versionId !== liveId,
    show: () => {
      setOpen(true);

      if (isInDoubt || isPartial) {
        return;
      }

      setStep({ name: 'checking' });
      void runOnce(check);
    },
    close: () => {
      if (running.current) {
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
