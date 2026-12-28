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
  findOverwritten,
  listChanges,
  listOptions,
  type ChangedOption,
  type EditorChange,
  type VersionExtras,
} from '../model/editor-diff';
import type { EditorDraft } from '../model/editor-draft';
import { getRemaining } from '../model/remaining';
import type { SaveWith } from '../../use-report-work';
import { readNamedOptions } from './apply-refusals';
import { isTakenOverError, type StoredStock } from './editor-saver';
import { inheritMatchings } from './load-editor';
import { WriteBlocked } from './open-writes';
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
  getRules: () => LoadedVersion['rules'];
  getDraft: () => EditorDraft;
  sendWrite: SaveWith;
  flush: () => Promise<void>;
  explainUnsaved: () => string[];
  isUnsettled: () => boolean;
  readStock: () => Promise<StoredStock>;
  hasHeldStock: () => boolean;
  planHeldStock: () => Promise<HeldStockPlan>;
  chooseHeldStock: (choices: HeldChoices) => Promise<void>;
  settleHeldStock: () => void;
  reportRefusal: (error: unknown) => void;
  onApplied: () => void;
};

const NOT_SAVED = '저장하지 못해서 반영하지 않았어요. 다시 눌러 주세요.';
const NOT_ALLOWED = '볼 권한이 없는 값이 있어서 반영할 수 없어요.';
const NOT_READ = '바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.';
const IN_DOUBT =
  '쇼핑몰에 반영됐는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.';
const HELD_CHANGED =
  '그 사이 재고 연결이나 판매 방식이 바뀐 옵션이 있어서 반영하지 않았어요. 다시 눌러 주세요.';

const PRICES = '가격';
const STOCK = '재고 연결과 판매 방식';
const STOCK_LEFT_OUT =
  '볼 권한이 없어서 바꾼 재고 연결과 판매 방식은 반영하지 않아요. 반영하면 이 화면에서도 사라져요.';
const NOTHING_HELD: HeldStockPlan = { changes: [], refused: [] };
const EXTRAS = '추가 상품, 수량 할인, 멤버십 전용 구매';

class ReadFailed extends Error {
  constructor(
    readonly what: string,
    readonly isDenied: boolean
  ) {
    super(`${what} was not read`);
  }
}

function named<T>(what: string, request: Promise<T>): Promise<T> {
  return request.catch((error) => {
    throw new ReadFailed(what, parseServerError(error).denied);
  });
}

function toError(title: string): VersionLifecycleError {
  return { title, details: [] };
}

function readExtras(
  masterId: string,
  versionId: string
): Promise<VersionExtras & Pick<LoadedVersion, 'version'>> {
  return Promise.all([
    products.versions.getAddons(masterId, versionId),
    products.pricing.versions.getQuantityDiscount(masterId, versionId),
    products.versions.getById(masterId, versionId),
  ]).then(([addons, discount, version]) => ({
    version,
    addons,
    discount,
    requiresMembership: version.purchaseConstraint?.requiresMembership ?? false,
  }));
}

function pickStock(
  version: LoadedVersion['version'],
  stock: StoredStock | null
): LoadedVersion {
  return {
    version,
    rules: null,
    matchings:
      stock && version.variants.flatMap(({ id }) => stock.items.get(id) ?? []),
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
  getRules,
  getDraft,
  sendWrite,
  flush,
  explainUnsaved,
  isUnsettled,
  readStock,
  hasHeldStock,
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
  const isStockUnseen = useRef(false);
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

  async function readAll(unseen: string[]) {
    const [before, after, liveRules] = await Promise.all([
      named(EXTRAS, readExtras(masterId, liveId)),
      named(EXTRAS, readExtras(masterId, getVersionId())),
      unseen.includes(PRICES)
        ? null
        : named(PRICES, products.pricing.versions.getRules(liveId)),
    ]);
    const stock = unseen.includes(STOCK)
      ? null
      : await named(STOCK, readStock());

    return { before, after, liveRules, stock };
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

    if (getVersionId() === liveId) {
      setStep({ name: 'same' });

      return;
    }

    const unseen = [
      live.rules && rules ? [] : PRICES,
      live.matchings && loaded.matchings ? [] : STOCK,
    ].flat();

    isStockUnseen.current = unseen.includes(STOCK);

    let read: Awaited<ReturnType<typeof readAll>>;

    try {
      read = await readAll(unseen);
    } catch (readError) {
      if (!(readError instanceof ReadFailed)) {
        throw readError;
      }

      fail(readError.isDenied ? NOT_ALLOWED : NOT_READ, [readError.what]);

      return;
    }

    const { before, after, liveRules, stock } = read;

    if (stock && stock.heldIds.size > HELD_LIMIT) {
      fail(HELD_LIMIT_REASON);

      return;
    }

    const now = { ...pickStock(before.version, stock), rules: liveRules };
    const publishedById = new Map(
      inheritMatchings(pickStock(after.version, stock), now)?.map((item) => [
        item.variantId,
        item,
      ])
    );
    const published = {
      ...draft,
      rows: draft.rows.map((row) => {
        const item = publishedById.get(row.variantId ?? '');

        return item && !stock?.heldIds.has(item.variantId)
          ? { ...row, ...readStored(item) }
          : row;
      }),
    };
    const mine = { ...loaded, rules, version: after.version };
    const contents = listChanges(now, mine, published, rules);
    const overwritten = findOverwritten(live, now, contents);
    const changes = [...contents, ...compareExtras(before, after)];

    if (changes.length === 0 && unseen.length === 0) {
      setStep({ name: 'same' });

      return;
    }

    setStep({
      name: 'confirm',
      changes: [...changes, ...compareMembershipPurchase(before, after)],
      notes: [
        ...(unseen.length > 0
          ? [
              `볼 권한이 없어서 여기에 보여 주지 못하는 값이 있어요: ${unseen.join(', ')}`,
            ]
          : []),
        ...(isStockUnseen.current && hasHeldStock() ? [STOCK_LEFT_OUT] : []),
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
    const plan = isStockUnseen.current
      ? NOTHING_HELD
      : await planHeldStock().catch(() => null);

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
      await sendWrite(() =>
        publish({
          masterId,
          versionId: request.versionId,
          expectedActiveVersionId: liveId,
          expectedOwnerId: request.expectedOwnerId,
          heldStock: request.heldStock,
        })
      );
    } catch (publishError) {
      if (publishError instanceof WriteBlocked) {
        throw publishError;
      }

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
          const outcome = await sendWrite(publishOnce).catch((error) => {
            if (!(error instanceof WriteBlocked)) {
              throw error;
            }

            setError(toError(error.message));

            return null;
          });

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
