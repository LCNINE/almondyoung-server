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
  OVERLAP_TITLE,
  compareExtras,
  compareMembershipPurchase,
  describeOverlap,
  findOverwritten,
  listChanges,
  listOptions,
  type ChangedOption,
  type EditorChange,
  type Overlap,
  type VersionExtras,
} from '../model/editor-diff';
import type { EditorDraft } from '../model/editor-draft';
import { getRemaining } from '../model/remaining';
import { readNamedOptions } from './apply-refusals';
import { isTakenOverError } from './editor-saver';
import { inheritMatchings, nullWhenDenied, readMatchings } from './load-editor';
import { trackWrite } from './open-writes';
import {
  HELD_LIMIT,
  HELD_LIMIT_REASON,
  type HeldChoices,
  type HeldStockPlan,
  type LoadedEditor,
  type LoadedVersion,
  readStored,
} from './save-plan';

export type ApplyStep =
  | { name: 'checking' }
  | { name: 'blocked' }
  | { name: 'failed' }
  | { name: 'same' }
  | { name: 'unchecked'; notes: string[] }
  | { name: 'confirm'; changes: EditorChange[]; notes: string[] }
  | { name: 'conflict' }
  | { name: 'changed'; options: ChangedOption[] }
  | { name: 'replaced' | 'deleted' }
  | { name: 'refused'; labels: string[] };

export type ApplyEnd = 'partial' | 'replaced' | 'deleted';

type Outcome = 'published' | 'conflict' | 'waiting' | ApplyEnd;

type PublishRequest = {
  versionId: string;
  expectedOwnerId: string | null | undefined;
  heldStock: HeldStockChangeDto[];
};

const PUBLISH_CODES = [
  'ACTIVE_VERSION_CHANGED',
  'DRAFT_OWNER_CHANGED',
  'HELD_STOCK_CHANGED',
  'HELD_STOCK_NOT_APPLIED',
  'VERSION_REPLACED',
  'VERSION_DELETED',
];

type Input = {
  loaded: LoadedEditor;
  versionId: string;
  getVersionId: () => string;
  getOwnerId: () => string | null | undefined;
  getLive: () => LoadedVersion | undefined;
  getRules: () => LoadedVersion['rules'];
  getDraft: () => EditorDraft;
  getOverlap: () => Overlap;
  flush: () => Promise<void>;
  explainUnsaved: () => string[];
  isUnsettled: () => boolean;
  countHeld: (rows?: EditorDraft['rows']) => number;
  planHeldStock: () => Promise<HeldStockPlan>;
  chooseHeldStock: (choices: HeldChoices) => Promise<void>;
  settleHeldStock: () => void;
  reportRefusal: (error: unknown) => void;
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
): Promise<(VersionExtras & Pick<LoadedVersion, 'version'>) | null> {
  return nullWhenDenied(
    Promise.all([
      products.versions.getAddons(masterId, versionId),
      products.pricing.versions.getQuantityDiscount(masterId, versionId),
      products.versions.getById(masterId, versionId),
    ]).then(([addons, discount, version]) => ({
      version,
      addons,
      discount,
      requiresMembership:
        version.purchaseConstraint?.requiresMembership ?? false,
    }))
  );
}

async function readStock(
  live: LoadedVersion['version'],
  draft: LoadedVersion['version']
) {
  const ids = [live, draft].flatMap(({ variants }) =>
    variants.map(({ id }) => id)
  );
  const items = await nullWhenDenied(readMatchings([...new Set(ids)]));
  const itemById = new Map(items?.map((item) => [item.variantId, item]));
  const pick = (version: LoadedVersion['version']): LoadedVersion => ({
    version,
    rules: null,
    matchings:
      items && version.variants.flatMap(({ id }) => itemById.get(id) ?? []),
  });

  return {
    live: pick(live).matchings,
    published: inheritMatchings(pick(draft), pick(live)),
  };
}

function isRefused(error: unknown): boolean {
  const { status } = parseServerError(error);

  return status !== null && status >= 400 && status < 500 && status !== 408;
}

function isPublishAnswer(error: unknown): boolean {
  const { status, code } = parseServerError(error);

  return status === 409 && code !== null && PUBLISH_CODES.includes(code);
}

function explainDoubt(error: unknown): VersionLifecycleError {
  return {
    title: IN_DOUBT,
    details: isRefused(error) ? [formatVersionLifecycleError(error).title] : [],
  };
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
  getOwnerId,
  getLive,
  getRules,
  getDraft,
  getOverlap,
  flush,
  explainUnsaved,
  isUnsettled,
  countHeld,
  planHeldStock,
  chooseHeldStock,
  settleHeldStock,
  reportRefusal,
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
  const [ended, setEnded] = useState<ApplyEnd | null>(null);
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

  function fail(title: string, details: string[] = []) {
    setStep({ name: 'failed' });
    setError({ title, details });
  }

  async function check() {
    const isSaved = await flush().then(
      () => true,
      () => false
    );
    const draft = getDraft();
    const rules = getRules();
    const missing = getRemaining(draft, { ...loaded, rules }).filter(
      (item) => item.missing > 0 && !item.unknown
    );

    if (isUnsettled() || missing.some((item) => item.required)) {
      setStep({ name: 'blocked' });

      return;
    }

    if (!isSaved) {
      fail(NOT_SAVED, explainUnsaved());

      return;
    }

    if (countHeld() > HELD_LIMIT) {
      fail(HELD_LIMIT_REASON);

      return;
    }

    if (getVersionId() === liveId) {
      setStep({ name: 'same' });

      return;
    }

    let extras: Awaited<ReturnType<typeof readExtras>>[];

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
    const seen = getLive() ?? loaded;
    let stock: Awaited<ReturnType<typeof readStock>> | null;

    try {
      stock =
        seen.matchings &&
        (await readStock(
          before?.version ?? seen.version,
          after?.version ?? loaded.version
        ));
    } catch {
      fail(NOT_READ);

      return;
    }

    const publishedById = new Map(
      stock?.published?.map((item) => [item.variantId, item])
    );
    const published = {
      ...draft,
      rows: draft.rows.map((row) => {
        const item = publishedById.get(row.variantId ?? '');

        return item && countHeld([row]) === 0
          ? { ...row, ...readStored(item) }
          : row;
      }),
    };
    const unread = [
      live.rules && loaded.rules ? null : '가격',
      live.matchings && loaded.matchings ? null : '재고 연결과 판매 방식',
      before && after ? null : '추가 상품, 수량 할인, 멤버십 전용 구매',
    ].filter((name) => name !== null);
    const notes = unread.map(
      (name) => `볼 권한이 없어서 비교하지 못했어요: ${name}`
    );
    const now = {
      ...seen,
      version: before?.version ?? seen.version,
      matchings: stock?.live ?? seen.matchings,
    };
    const mine = after ? { ...loaded, rules, version: after.version } : loaded;
    const contents = listChanges(now, mine, published, rules);
    const overwritten = findOverwritten(live, now, contents);
    const changes = [
      ...contents,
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
        ...describeOverlap(getOverlap()).map(
          (line) => `${OVERLAP_TITLE} ${line}`
        ),
        ...(overwritten.length > 0
          ? [
              `편집하는 동안 쇼핑몰에서 바뀐 내용이 있어요. 반영하면 이 화면의 값으로 바뀌어요: ${overwritten.join(', ')}`,
            ]
          : []),
        ...(missing.some((item) => item.key === 'stock')
          ? ['재고를 연결하지 않은 옵션은 주문이 들어와도 출고할 수 없어요.']
          : []),
      ],
    });
  }

  async function planRequest(): Promise<PublishRequest | 'changed' | null> {
    const plan = await planHeldStock().catch(() => null);

    if (!plan) {
      return null;
    }

    const options = listOptions(plan.refused);

    if (options.length > 0) {
      setStep({ name: 'changed', options });

      return 'changed';
    }

    return {
      versionId: getVersionId(),
      expectedOwnerId: getOwnerId(),
      heldStock: plan.changes,
    };
  }

  async function send(request: PublishRequest): Promise<Outcome | null> {
    try {
      await publish({
        masterId,
        versionId: request.versionId,
        expectedActiveVersionId: liveId,
        expectedOwnerId: request.expectedOwnerId,
        heldStock: request.heldStock,
      });
    } catch (publishError) {
      const isAnswered = pending.current
        ? isPublishAnswer(publishError)
        : isRefused(publishError);

      if (!isAnswered) {
        pending.current = request;
        setIsInDoubt(true);
        setError(explainDoubt(publishError));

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

  async function readRefusal(publishError: unknown): Promise<Outcome> {
    const { code } = parseServerError(publishError);
    const { rows } = getDraft();

    if (code === 'ACTIVE_VERSION_CHANGED') {
      return 'conflict';
    }

    if (isTakenOverError(publishError)) {
      reportRefusal(publishError);
      setOpen(false);

      return 'waiting';
    }

    if (code === 'HELD_STOCK_NOT_APPLIED') {
      setEnded('partial');
      setStep({
        name: 'refused',
        labels: readNamedOptions(publishError, rows) ?? [],
      });

      return 'partial';
    }

    if (code === 'VERSION_REPLACED' || code === 'VERSION_DELETED') {
      const end = code === 'VERSION_REPLACED' ? 'replaced' : 'deleted';
      setEnded(end);
      setStep({ name: end });

      return end;
    }

    if (code !== 'HELD_STOCK_CHANGED' || (await planRequest()) !== 'changed') {
      setError(explainRefusal(publishError, rows));
    }

    return 'waiting';
  }

  async function publishOnce(): Promise<Outcome | null> {
    const request = pending.current ?? (await planRequest());

    if (request === null) {
      setError(toError(NOT_READ));
    }

    return request && request !== 'changed' ? send(request) : null;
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
    ended,
    isPublishing,
    hasDraft: versionId !== liveId,
    show: () => {
      setOpen(true);

      if (isInDoubt || ended) {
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
    choose: (choices: HeldChoices) =>
      void runOnce(async () => {
        setStep({ name: 'checking' });
        await chooseHeldStock(choices);
        await check();
      }),
    confirm: () =>
      void runOnce(() =>
        sendWhilePublishing(async () => {
          const outcome = await trackWrite(masterId, publishOnce());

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
