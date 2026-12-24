'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import {
  CS_TITLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_PRIMARY,
} from '@/components/common/list-styles';
import {
  CONTACT_OUTCOMES,
  followUpText,
  outcomeLabel,
} from '@/lib/api/domains/orders/order-cs.shape';
import { orderCsClient } from '@/lib/api/domains/orders/order-cs.client';
import { parseServerError } from '@/lib/api/server-error';
import {
  orderCsKeys,
  useCreateOrderContact,
  useOrderContacts,
} from '@/lib/services/orders/order-cs';
import { useMe } from '@/lib/services/auth/queries';
import {
  clearContactDraft,
  loadContactDraft,
  saveContactDraft,
} from '@/features/cs/order-lookup/contact-draft-recovery';
import { hasDifferentCsDraftOwner } from '@/features/cs/order-lookup/cs-draft-owner';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { cn } from '@/lib/utils/ui';
import {
  contactAttemptKey,
  emptyContactDraft,
  type ContactDraft,
} from './cs-drafts';

/** 내용이 바뀌면 다른 저장이다 — 앞 시도가 이미 들어갔을 수 있어 새 id 로 보낸다. */
const edit = (
  draft: ContactDraft,
  patch: Partial<ContactDraft>
): ContactDraft => ({
  ...draft,
  ...patch,
  requestId: crypto.randomUUID(),
});

const timeText = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    dateStyle: 'short',
    timeStyle: 'short',
  });

type ContactLogProps = {
  salesOrderId: string;
  draft: ContactDraft;
  onDraft: (
    draft: ContactDraft,
    expectedRequestId?: string,
    expectedAttempt?: string
  ) => void | boolean;
  showRecords?: boolean;
  recoveryMode?: boolean;
  hideOutcomePicker?: boolean;
  canApplyResult?: () => boolean;
};

export function ContactLog(props: ContactLogProps) {
  return props.recoveryMode ? (
    <RecoverableContactLog {...props} />
  ) : (
    <LegacyContactLog {...props} />
  );
}

function LegacyContactLog(props: ContactLogProps) {
  const { draft, onDraft } = props;
  const contacts = useOrderContacts(
    props.salesOrderId,
    props.showRecords !== false
  );
  const create = useCreateOrderContact();
  const names = useOperatorNames(
    props.showRecords === false
      ? []
      : (contacts.data?.map((c) => c.authorId) ?? [])
  );
  const today = kstToday();

  const save = () => {
    if (!draft.outcome) {
      toast.error('통화함·부재·문자 중 하나를 고르세요.');
      return;
    }
    create.mutate(
      {
        id: draft.requestId,
        salesOrderId: props.salesOrderId,
        outcome: draft.outcome,
        body: draft.body.trim(),
        followUpOn: draft.followUpOn || null,
      },
      {
        onSuccess: () => {
          onDraft(emptyContactDraft());
          toast.success('연락 기록을 남겼습니다.');
        },
        onError: (error) => {
          const parsed = parseServerError(error);
          toast.error(
            parsed.status === null
              ? '저장 여부를 확인하지 못했습니다. 다시 누르면 한 번만 남습니다.'
              : parsed.message
          );
        },
      }
    );
  };

  return (
    <section aria-label="연락 기록" className="flex flex-col gap-1.5">
      <h3 className={CS_TITLE}>연락 기록</h3>
      <Can run={useCreateOrderContact}>
        <div className="flex flex-wrap items-center gap-1 border-y border-[#dbdbdb] bg-[#f8f8f8] px-2 py-1.5">
          {CONTACT_OUTCOMES.map((o) => (
            <button
              key={o.key}
              type="button"
              aria-pressed={draft.outcome === o.key}
              disabled={create.isPending}
              onClick={() => onDraft(edit(draft, { outcome: o.key }))}
              className={cn(
                LIST_SMALL,
                'focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                draft.outcome === o.key &&
                  'border-[#025497] bg-[#e9f2fc] font-bold text-[#025497] hover:bg-[#e9f2fc]'
              )}
            >
              {o.label}
            </button>
          ))}
          <input
            aria-label="연락 내용"
            className={cn(LIST_INPUT, 'ml-1 h-[25px] min-w-48 flex-1')}
            placeholder="예: 먼저 받겠다고 함"
            maxLength={1000}
            value={draft.body}
            disabled={create.isPending}
            onChange={(e) => onDraft(edit(draft, { body: e.target.value }))}
          />
          <label className="ml-1 flex items-center gap-1 text-[12px] text-[#666]">
            다시 연락
            <input
              type="date"
              aria-label="다시 연락할 날"
              className={cn(LIST_INPUT, 'h-[25px] w-36 px-1.5')}
              min={today}
              value={draft.followUpOn}
              disabled={create.isPending}
              onChange={(e) =>
                onDraft(edit(draft, { followUpOn: e.target.value }))
              }
            />
          </label>
          <button
            type="button"
            className={cn(LIST_SMALL_PRIMARY, 'ml-1')}
            disabled={create.isPending || !draft.outcome}
            onClick={save}
          >
            {create.isPending ? '저장 중…' : '남기기'}
          </button>
        </div>
      </Can>
      {props.showRecords === false ? null : contacts.data === undefined ? (
        contacts.isError ? (
          <RetryLine
            text="연락 기록을 불러오지 못했습니다."
            onRetry={() => void contacts.refetch()}
          />
        ) : (
          <p className="text-[12px] text-[#666]">불러오는 중…</p>
        )
      ) : (
        <>
          {contacts.isError && (
            <RetryLine
              text="새 기록을 확인하지 못했습니다. 아래는 조금 전 기록입니다."
              onRetry={() => void contacts.refetch()}
            />
          )}
          {contacts.data.length === 0 ? (
            <p className="text-[12px] text-[#666]">
              아직 연락 기록이 없습니다.
            </p>
          ) : (
            <ul
              aria-label="연락 기록 목록"
              className="max-h-40 space-y-0.5 overflow-y-auto text-[12px]"
            >
              {contacts.data.map((c, i) => {
                // 다시 연락할 날은 가장 최근 기록의 것만 살아 있다
                const follow =
                  i === 0 ? followUpText(c.followUpOn, today) : null;
                return (
                  <li key={c.id} className="flex flex-wrap gap-x-2">
                    <span className="tabular-nums text-[#666]">
                      {timeText(c.at)}
                    </span>
                    {names(c.authorId) && <span>{names(c.authorId)}</span>}
                    <span className="font-bold">{outcomeLabel(c.outcome)}</span>
                    {c.body && <span className="break-all">{c.body}</span>}
                    {follow && (
                      <span
                        className={cn(
                          follow.due && 'font-semibold text-red-600'
                        )}
                      >
                        {follow.text}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function RecoverableContactLog(props: ContactLogProps) {
  const { draft, onDraft, salesOrderId } = props;
  const create = useCreateOrderContact();
  const queryClient = useQueryClient();
  const userId = useMe().data?.id;
  const today = kstToday();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [showListCheck, setShowListCheck] = useState(false);
  const [previousBody, setPreviousBody] = useState<string | null>(null);
  const lastUserId = useRef<string | undefined>(undefined);
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  const mayApply = () =>
    (props.canApplyResult?.() ?? true) &&
    (!userId || !hasDifferentCsDraftOwner(userId));

  useEffect(() => {
    if (!userId) return;

    const saved = loadContactDraft(userId, salesOrderId);
    if (saved) {
      onDraftRef.current(saved);
      setShowListCheck(saved.outcomeUnknown === true);
    } else if (lastUserId.current && lastUserId.current !== userId) {
      onDraftRef.current(emptyContactDraft());
    }

    lastUserId.current = userId;
  }, [userId, salesOrderId]);

  const update = (
    next: ContactDraft,
    expectedRequestId?: string,
    expectedAttempt?: string
  ) => {
    if (!mayApply()) return false;
    if (userId && expectedRequestId) {
      const saved = loadContactDraft(userId, salesOrderId);
      if (saved && saved.requestId !== expectedRequestId) return false;
    }

    if (onDraft(next, expectedRequestId, expectedAttempt) === false)
      return false;
    if (userId) {
      setStorageUnavailable(!saveContactDraft(userId, salesOrderId, next));
    }
    return true;
  };

  const change = (patch: Partial<ContactDraft>) => {
    update({
      ...draft,
      ...patch,
      requestId: draft.keepRequestId ? draft.requestId : crypto.randomUUID(),
    });
    setMessage('');
    setPreviousBody(null);
  };

  const finish = (fromList = false, sentDraft = draft) => {
    if (!mayApply()) return;
    const expectedRequestId = sentDraft.requestId;
    const applied =
      onDraft(
        emptyContactDraft(),
        expectedRequestId,
        contactAttemptKey(sentDraft)
      ) !== false;

    let cleared = false;
    if (userId) {
      const saved = loadContactDraft(userId, salesOrderId);
      if (saved && contactAttemptKey(saved) === contactAttemptKey(sentDraft)) {
        clearContactDraft(userId, salesOrderId);
        cleared = true;
      }
    }
    if (!applied && !cleared) return;
    setMessage('연락 기록을 남겼습니다. 이 주문의 기록에서 확인해 주세요.');
    setShowListCheck(false);
    setPreviousBody(null);
    if (fromList) {
      void queryClient.invalidateQueries({
        queryKey: orderCsKeys.contacts(salesOrderId),
      });
      void queryClient.invalidateQueries({
        queryKey: ['sales-orders', 'work-view'],
      });
    }
  };

  const onFailure = async (error: unknown, wasUnknown: boolean) => {
    if (!mayApply()) return;
    const parsed = parseServerError(error);
    const definite = [400, 403, 404, 409].includes(parsed.status ?? -1);

    if (wasUnknown && parsed.status === 409) {
      try {
        const rows = await orderCsClient.contacts(salesOrderId);
        if (!mayApply()) return;
        const previous = rows.find((row) => row.id === draft.requestId);
        if (!previous) {
          setShowListCheck(true);
          setMessage(
            '앞 요청의 기록을 목록에서 확인하지 못했습니다. 다시 읽어 확인해 주세요.'
          );
          return;
        }

        setPreviousBody(previous.body);
        void queryClient.invalidateQueries({
          queryKey: orderCsKeys.contacts(salesOrderId),
        });
        void queryClient.invalidateQueries({
          queryKey: ['sales-orders', 'work-view'],
        });
      } catch {
        if (!mayApply()) return;
        setShowListCheck(true);
        setMessage(
          '앞 요청의 기록을 읽지 못했습니다. 권한을 확인한 뒤 목록에서 다시 확인해 주세요.'
        );
        return;
      }

      update(
        {
          ...draft,
          requestId: crypto.randomUUID(),
          outcomeUnknown: false,
          sent: undefined,
          keepRequestId: false,
        },
        draft.requestId,
        contactAttemptKey(draft)
      );
      setMessage(
        '앞에 쓰신 글이 이미 저장됐습니다. 목록의 앞 글을 보고 지금 글을 새 기록으로 남겨 주세요.'
      );
      setShowListCheck(false);
      return;
    }

    if (wasUnknown) {
      setShowListCheck(true);
      setMessage(
        parsed.status === 403
          ? '확인 권한이 바뀌었습니다. 기록 목록을 확인해 주세요. 목록도 읽지 못하면 권한 관리자에게 확인을 부탁해 주세요.'
          : '저장 여부를 아직 확인하지 못했습니다. 같은 글로 다시 확인하거나 목록에서 확인해 주세요.'
      );
      return;
    }

    if (definite) {
      const applied = update(
        { ...draft, outcomeUnknown: false, sent: undefined },
        draft.requestId,
        contactAttemptKey(draft)
      );
      if (!applied && userId) {
        const saved = loadContactDraft(userId, salesOrderId);
        if (saved && contactAttemptKey(saved) === contactAttemptKey(draft)) {
          clearContactDraft(userId, salesOrderId);
        }
      }
      setMessage(parsed.message);
      toast.error(parsed.message);
      return;
    }

    setShowListCheck(false);
    setMessage(
      '저장 여부를 확인하지 못했습니다. 글을 잠시 두고 같은 요청으로 다시 확인해 주세요.'
    );
  };

  const send = (retry = false) => {
    if (create.isPending || !userId) return;
    const sent = retry
      ? draft.sent
      : draft.outcome
        ? {
            outcome: draft.outcome,
            body: draft.body.trim(),
            followUpOn: draft.followUpOn || null,
          }
        : null;
    if (!sent) return;

    const pending = { ...draft, outcomeUnknown: true, sent };
    if (!retry) update(pending);
    setMessage('');
    void (async () => {
      try {
        await create.mutateAsync({
          id: draft.requestId,
          salesOrderId,
          ...sent,
        });
        finish(false, draft);
      } catch (error) {
        await onFailure(error, retry || draft.keepRequestId === true);
      }
    })();
  };

  const checkList = async () => {
    if (!draft.outcomeUnknown || checking) return;
    setChecking(true);
    try {
      const rows = await orderCsClient.contacts(salesOrderId);
      if (rows.some((row) => row.id === draft.requestId)) {
        finish(true);
        return;
      }

      update({
        ...draft,
        outcomeUnknown: false,
        keepRequestId: true,
        sent: undefined,
      });
      setMessage(
        '목록에서 이 글을 찾지 못했습니다. 글을 고쳐 다시 남길 수 있습니다. 같은 요청 ID로 보내 중복은 막습니다.'
      );
      setShowListCheck(false);
    } catch {
      setMessage(
        '연락 목록을 다시 읽지 못했습니다. 권한을 확인한 뒤 같은 요청으로 다시 확인해 주세요.'
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <section aria-label="연락 기록" className="flex flex-col gap-1.5">
      {!props.hideOutcomePicker && <h3 className={CS_TITLE}>연락 기록</h3>}
      <Can
        run={useCreateOrderContact}
        fallback={
          <p role="alert" className="text-xs text-red-600">
            연락 기록을 남기려면 CS 작성 권한이 필요합니다. 권한 담당자에게
            확인해 주세요.
          </p>
        }
      >
        <div className="flex flex-wrap items-center gap-1 border-y border-[#dbdbdb] bg-[#f8f8f8] px-2 py-1.5">
          {!props.hideOutcomePicker &&
            CONTACT_OUTCOMES.map((outcome) => (
              <button
                key={outcome.key}
                type="button"
                aria-pressed={draft.outcome === outcome.key}
                disabled={!userId || create.isPending || draft.outcomeUnknown}
                onClick={() => change({ outcome: outcome.key })}
                className={LIST_SMALL}
              >
                {outcome.label}
              </button>
            ))}
          <input
            aria-label="연락 내용"
            className={cn(LIST_INPUT, 'ml-1 h-[25px] min-w-48 flex-1')}
            maxLength={1000}
            value={draft.body}
            disabled={!userId || create.isPending || draft.outcomeUnknown}
            onChange={(event) => change({ body: event.target.value })}
          />
          <label className="ml-1 flex items-center gap-1 text-[12px] text-[#666]">
            다시 연락
            <input
              type="date"
              aria-label="다시 연락할 날"
              className={cn(LIST_INPUT, 'h-[25px] w-36 px-1.5')}
              min={today}
              value={draft.followUpOn}
              disabled={!userId || create.isPending || draft.outcomeUnknown}
              onChange={(event) => change({ followUpOn: event.target.value })}
            />
          </label>
          <button
            type="button"
            className={LIST_SMALL_PRIMARY}
            disabled={
              create.isPending ||
              draft.outcomeUnknown ||
              !draft.outcome ||
              !userId
            }
            onClick={() => send()}
          >
            {create.isPending ? '저장 중…' : '남기기'}
          </button>
        </div>
      </Can>
      <p className="text-xs text-gray-500">
        연락 기록에 저장합니다. 저장 뒤에는 고치거나 지울 수 없습니다.
      </p>
      {draft.outcomeUnknown && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-xs text-amber-800"
        >
          <span>
            저장 결과를 확인 중입니다. 글과 유형은 확인이 끝날 때까지 잠깁니다.
          </span>
          <button
            type="button"
            className={LIST_SMALL}
            disabled={create.isPending}
            onClick={() => send(true)}
          >
            다시 확인
          </button>
          {showListCheck && (
            <button
              type="button"
              className={LIST_SMALL}
              disabled={checking}
              onClick={() => void checkList()}
            >
              목록에서 확인
            </button>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-xs">
          {message}
        </p>
      )}
      {previousBody !== null && (
        <p className="text-xs">앞에 저장된 글: {previousBody}</p>
      )}
      {storageUnavailable && (
        <p role="alert" className="text-xs text-red-600">
          브라우저에 초안을 보관하지 못했습니다. 이 화면을 닫기 전에 저장 결과를
          확인해 주세요.
        </p>
      )}
    </section>
  );
}

export function RetryLine(props: { text: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2 text-[12px] text-red-600"
    >
      <span>{props.text}</span>
      <button type="button" className={LIST_SMALL} onClick={props.onRetry}>
        다시 시도
      </button>
    </div>
  );
}
