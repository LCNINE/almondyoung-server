'use client';

import { useEffect, useRef, useState } from 'react';
import { Can } from '@/components/auth/can';
import { useCan, useCanRun } from '@/hooks/use-permission';
import { useMe } from '@/lib/services/auth/queries';
import { useCreateCsIntake } from '@/lib/services/cs-intakes/mutations';
import type { CsIntakeResult } from './cs-intake.client';
import {
  clearCsIntakeDraft,
  loadCsIntakeDraft,
  saveCsIntakeDraft,
  type CsIntakeDraft,
} from './cs-intake-recovery';
import { CONTACT_REASON_OPTIONS, isCsContactReason } from './contact-reason';

const conflictMessages: Record<string, string> = {
  CS_INTAKE_BODY_MISMATCH:
    '이 접수 ID에는 다른 내용이 저장돼 있습니다. 연결된 CS 건을 확인하고 새 접수를 시작해 주세요.',
  CS_INTAKE_ORDER_MISMATCH:
    '이 접수 ID는 다른 주문에 연결돼 있습니다. 현재 주문과 접수 ID를 다시 확인해 주세요.',
  CS_INTAKE_ACTOR_MISMATCH:
    '다른 담당자가 저장한 접수입니다. 연결된 CS 건을 확인하고 담당자에게 넘겨 주세요.',
};

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('statusCode' in error))
    return null;
  return typeof error.statusCode === 'number' ? error.statusCode : null;
}

function conflictCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('response' in error))
    return null;
  const response = error.response;
  if (
    typeof response !== 'object' ||
    response === null ||
    !('code' in response)
  )
    return null;
  return typeof response.code === 'string' ? response.code : null;
}

function newDraft(userId: string, orderId: string): CsIntakeDraft {
  return {
    userId,
    orderId,
    intakeId: crypto.randomUUID(),
    subject: '',
    description: '',
    initialStatus: null,
    priority: 'normal',
    contactReason: null,
    createdAt: Date.now(),
    outcomeUnknown: false,
  };
}

const holdReasonTitle = {
  standard: '발송 보류 · 일반 보류',
  order_edit: '발송 보류 · 주문 수정',
  other: '발송 보류 · 직접 입력',
} as const;

export function CsIntakeForm({
  orderId,
  intakeRequest,
  onIntakeRequestHandled,
  onSaved,
  onCheckLinked,
  onSelectLinked,
}: {
  orderId: string;
  intakeRequest?: {
    orderId: string;
    reason: keyof typeof holdReasonTitle;
    id: number;
  };
  onIntakeRequestHandled?: (id: number) => void;
  onSaved: (result: CsIntakeResult) => Promise<void> | void;
  onCheckLinked: () => Promise<string[]>;
  onSelectLinked: (caseId: string) => void;
}) {
  const me = useMe();
  const canReadCase = useCan(['cs.inquiry.read']);
  const canWriteCase = useCanRun(useCreateCsIntake);
  const canCheckLinked = canReadCase.status === 'ready' && canReadCase.allowed;
  const create = useCreateCsIntake();
  const [draft, setDraft] = useState<CsIntakeDraft | null>(null);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<{ caseId: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [checkedLinked, setCheckedLinked] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  const handledRequest = useRef<number | null>(null);
  const pendingFocusRequest = useRef<number | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const userId = me.data?.id;
  const canWriteCaseAllowed =
    canWriteCase.status === 'ready' && canWriteCase.allowed;
  const activeDraft =
    draft?.userId === userId && draft?.orderId === orderId ? draft : null;

  useEffect(() => {
    if (!userId) {
      setDraft(null);
      return;
    }

    setDraft(loadCsIntakeDraft(userId, orderId));
    setMessage('');
    setSaved(null);
    setConflict(false);
    setCheckedLinked(false);
    setStorageUnavailable(false);
  }, [userId, orderId]);

  useEffect(() => {
    if (!userId || !intakeRequest || intakeRequest.orderId !== orderId) return;
    if (handledRequest.current === intakeRequest.id) return;

    handledRequest.current = intakeRequest.id;
    pendingFocusRequest.current = intakeRequest.id;
    onIntakeRequestHandled?.(intakeRequest.id);
    const existing =
      loadCsIntakeDraft(userId, orderId) ??
      (draft?.userId === userId && draft.orderId === orderId ? draft : null);

    if (existing) {
      setDraft(existing);
      setMessage(
        existing.outcomeUnknown
          ? '저장 결과를 확인 중인 초안을 그대로 열었어요. 같은 접수 ID로 확인해 주세요.'
          : '작성 중인 CS 초안을 그대로 열었어요. 제목과 내용을 확인해 주세요.'
      );
      return;
    }

    const next = {
      ...newDraft(userId, orderId),
      subject: holdReasonTitle[intakeRequest.reason],
      contactReason:
        intakeRequest.reason === 'order_edit'
          ? ('order_change' as const)
          : null,
    };
    setDraft(next);
    if (!saveCsIntakeDraft(next)) setStorageUnavailable(true);
    setSaved(null);
    setConflict(false);
    setCheckedLinked(false);
    setMessage(
      intakeRequest.reason === 'order_edit'
        ? '제목과 문의 사유를 제안했어요. 처리 상태와 내용을 확인한 뒤 저장해 주세요.'
        : '제목만 채웠어요. 문의 사유와 처리 상태를 고른 뒤 저장해 주세요.'
    );
  }, [intakeRequest, userId, orderId, draft, onIntakeRequestHandled]);

  useEffect(() => {
    const section = sectionRef.current;
    if (pendingFocusRequest.current === null || !section) return;

    pendingFocusRequest.current = null;
    section.focus({ preventScroll: true });
    section.scrollIntoView?.({
      block: 'start',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }, [
    activeDraft,
    canWriteCase.status,
    canWriteCaseAllowed,
    intakeRequest?.id,
  ]);

  const updateDraft = (next: CsIntakeDraft) => {
    setDraft(next);
    if (!saveCsIntakeDraft(next)) setStorageUnavailable(true);
  };

  const start = () => {
    if (!userId) return;
    const next = activeDraft
      ? {
          ...activeDraft,
          intakeId: crypto.randomUUID(),
          initialStatus: null,
          createdAt: Date.now(),
          outcomeUnknown: false,
        }
      : newDraft(userId, orderId);

    updateDraft(next);
    setMessage('');
    setSaved(null);
    setConflict(false);
    setCheckedLinked(false);
  };

  const checkLinked = async () => {
    if (!canCheckLinked) return;

    try {
      const ids = await onCheckLinked();
      if (
        activeDraft?.outcomeUnknown &&
        !conflict &&
        ids.includes(activeDraft.intakeId)
      ) {
        clearCsIntakeDraft(activeDraft.userId, activeDraft.orderId);
        setDraft(null);
        setSaved({ caseId: activeDraft.intakeId });
        setMessage('이미 저장된 CS 건입니다. 연결된 CS 건에서 확인해 주세요.');
        onSelectLinked(activeDraft.intakeId);
        return;
      }

      setCheckedLinked(true);
    } catch {
      setMessage(
        '연결된 CS 건을 다시 읽지 못했습니다. 잠시 뒤 다시 확인해 주세요.'
      );
    }
  };

  const finishSaved = async (result: CsIntakeResult, sent: CsIntakeDraft) => {
    clearCsIntakeDraft(sent.userId, sent.orderId);
    setDraft(null);
    setSaved(result);
    const successMessage =
      result.result === 'created'
        ? 'CS 건을 저장하고 주문에 연결했습니다.'
        : '이미 저장된 CS 건입니다. 연결된 CS 건에서 확인해 주세요.';
    setMessage(successMessage);

    try {
      await onSaved(result);
    } catch {
      setMessage(`${successMessage} 연결 목록을 다시 불러와 주세요.`);
    }
  };

  const submit = async () => {
    if (
      !activeDraft ||
      !activeDraft.initialStatus ||
      !isCsContactReason(activeDraft.contactReason) ||
      !activeDraft.subject.trim() ||
      activeDraft.outcomeUnknown ||
      conflict ||
      submitting.current
    ) {
      return;
    }

    submitting.current = true;
    setSending(true);
    const sent = {
      ...activeDraft,
      subject: activeDraft.subject.trim(),
      initialStatus: activeDraft.initialStatus,
    };
    updateDraft(sent);
    if (!saveCsIntakeDraft({ ...sent, outcomeUnknown: true }))
      setStorageUnavailable(true);
    setMessage('');

    try {
      const result = await create.mutateAsync({
        intakeId: sent.intakeId,
        salesOrderId: sent.orderId,
        subject: sent.subject,
        description: sent.description,
        initialStatus: sent.initialStatus,
        priority: sent.priority,
        ...(sent.contactReason ? { contactReason: sent.contactReason } : {}),
      });

      await finishSaved(result, sent);
    } catch (error) {
      const status = errorStatus(error);
      const code = conflictCode(error);
      if (status === 409) {
        setConflict(true);
        setMessage(
          conflictMessages[code ?? ''] ??
            '접수 ID의 저장 결과가 충돌했습니다. 연결된 CS 건을 확인해 주세요.'
        );
      } else if (status === 400 || status === 403 || status === 404) {
        updateDraft(sent);
        setMessage(
          status === 403
            ? '이 접수를 저장할 권한이 없습니다. 권한을 확인해 주세요.'
            : '접수를 저장하지 못했습니다. 입력과 주문을 확인한 뒤 다시 시도해 주세요.'
        );
      } else {
        updateDraft({ ...sent, outcomeUnknown: true });
        setMessage(
          '저장 여부를 확인할 수 없습니다. 같은 접수 ID로 다시 확인해 주세요.'
        );
      }
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };

  const retryUnknown = async () => {
    if (
      !activeDraft?.outcomeUnknown ||
      !activeDraft.initialStatus ||
      submitting.current
    )
      return;

    submitting.current = true;
    setSending(true);
    try {
      const result = await create.mutateAsync({
        intakeId: activeDraft.intakeId,
        salesOrderId: activeDraft.orderId,
        subject: activeDraft.subject,
        description: activeDraft.description,
        initialStatus: activeDraft.initialStatus,
        priority: activeDraft.priority,
        ...(activeDraft.contactReason
          ? { contactReason: activeDraft.contactReason }
          : {}),
      });

      await finishSaved(result, activeDraft);
    } catch (error) {
      const code = conflictCode(error);
      if (errorStatus(error) === 409) {
        setConflict(true);
        setMessage(
          conflictMessages[code ?? ''] ??
            '접수 ID의 저장 결과가 충돌했습니다. 연결된 CS 건을 확인해 주세요.'
        );
      } else if (errorStatus(error) === 403) {
        setMessage(
          '저장 권한을 확인한 뒤 같은 접수 ID로 다시 확인해 주세요. 저장 여부가 아직 불명확합니다.'
        );
      } else if (errorStatus(error) === 400 || errorStatus(error) === 404) {
        updateDraft({ ...activeDraft, outcomeUnknown: false });
        setMessage(
          '접수를 저장하지 못했습니다. 입력과 권한을 확인한 뒤 다시 시도해 주세요.'
        );
      } else {
        setMessage(
          '저장 여부를 확인할 수 없습니다. 같은 접수 ID로 다시 확인해 주세요.'
        );
      }
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };

  if (
    (canWriteCase.status !== 'ready' || !canWriteCase.allowed) &&
    !activeDraft &&
    !saved
  )
    return (
      <section
        aria-label="주문 상담 접수"
        className="mt-4 border-t border-gray-100 pt-4"
      >
        <h3 className="text-sm font-semibold">주문 상담 접수</h3>
        <p role="alert" className="mt-1 text-xs text-red-600">
          {canWriteCase.status === 'error'
            ? '권한을 확인하지 못했습니다. 화면을 다시 불러온 뒤에도 같으면 권한 담당자에게 문의해 주세요.'
            : canWriteCase.status === 'loading'
              ? '상담 접수 권한을 확인하고 있습니다.'
              : '상담 접수에는 CS 작성 권한이 필요합니다. 권한 담당자에게 확인해 주세요.'}
        </p>
      </section>
    );

  return (
    <section
      ref={sectionRef}
      aria-label="주문 상담 접수"
      tabIndex={-1}
      className="mt-4 scroll-mt-20 border-t border-gray-100 pt-4"
    >
      <h3 className="text-sm font-semibold">주문 상담 접수</h3>
      <p className="mt-1 text-xs text-gray-500">
        연락 기록·주문 메모와 별도의 CS 건을 만듭니다.
      </p>

      {me.isPending && (
        <p className="mt-2 text-sm text-gray-500">담당자를 확인하는 중…</p>
      )}
      {me.isError && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          담당자를 확인할 수 없습니다.
        </p>
      )}

      {userId && !activeDraft && (
        <Can run={useCreateCsIntake}>
          <button
            type="button"
            className="mt-3 rounded-md border px-3 py-1 text-sm"
            disabled={sending}
            onClick={start}
          >
            새 CS 건 접수
          </button>
        </Can>
      )}

      {activeDraft && (
        <div className="mt-3 space-y-3 rounded-md border border-gray-200 p-3">
          <label className="block text-sm">
            상담 제목
            <input
              aria-label="상담 제목"
              maxLength={255}
              className="mt-1 w-full rounded-md border px-2 py-1"
              value={activeDraft.subject}
              disabled={
                activeDraft.outcomeUnknown ||
                conflict ||
                sending ||
                create.isPending
              }
              onChange={(event) =>
                updateDraft({ ...activeDraft, subject: event.target.value })
              }
            />
          </label>
          <label className="block text-sm">
            문의 사유
            <select
              aria-label="문의 사유"
              className="mt-1 w-full rounded-md border bg-white px-2 py-1"
              value={
                isCsContactReason(activeDraft.contactReason)
                  ? activeDraft.contactReason
                  : ''
              }
              disabled={
                activeDraft.outcomeUnknown ||
                conflict ||
                sending ||
                create.isPending
              }
              onChange={(event) =>
                updateDraft({
                  ...activeDraft,
                  contactReason:
                    CONTACT_REASON_OPTIONS.find(
                      (option) => option.value === event.target.value
                    )?.value ?? null,
                })
              }
            >
              <option value="">선택해 주세요</option>
              {CONTACT_REASON_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs text-gray-600">
            받은 상품 문제: 불량·파손·오배송·누락이면 반품·교환을 원해도 이
            사유를 고릅니다. 반품·교환: 상품에 문제가 없는 경우를 고릅니다.
          </p>
          <label className="block text-sm">
            처리 내용
            <textarea
              aria-label="처리 내용"
              className="mt-1 w-full rounded-md border px-2 py-1"
              value={activeDraft.description}
              disabled={
                activeDraft.outcomeUnknown ||
                conflict ||
                sending ||
                create.isPending
              }
              onChange={(event) =>
                updateDraft({
                  ...activeDraft,
                  description: event.target.value,
                })
              }
            />
          </label>
          <fieldset
            disabled={
              activeDraft.outcomeUnknown ||
              conflict ||
              sending ||
              create.isPending
            }
          >
            <legend className="text-sm">접수 시 처리 상태</legend>
            <label className="mr-4 text-sm">
              <input
                type="radio"
                name="cs-intake-status"
                checked={activeDraft.initialStatus === 'open'}
                onChange={() =>
                  updateDraft({ ...activeDraft, initialStatus: 'open' })
                }
              />{' '}
              처리 중
            </label>
            <label className="text-sm">
              <input
                type="radio"
                name="cs-intake-status"
                checked={activeDraft.initialStatus === 'closed'}
                onChange={() =>
                  updateDraft({ ...activeDraft, initialStatus: 'closed' })
                }
              />{' '}
              완료
            </label>
          </fieldset>
          <label className="block text-sm">
            <input
              type="checkbox"
              checked={activeDraft.priority === 'high'}
              disabled={
                activeDraft.outcomeUnknown ||
                conflict ||
                sending ||
                create.isPending
              }
              onChange={(event) =>
                updateDraft({
                  ...activeDraft,
                  priority: event.target.checked ? 'high' : 'normal',
                })
              }
            />{' '}
            중요
          </label>

          {!activeDraft.initialStatus && (
            <p className="text-xs text-amber-700">
              처리 상태를 선택해야 저장할 수 있습니다.
            </p>
          )}
          {!isCsContactReason(activeDraft.contactReason) &&
            !activeDraft.outcomeUnknown && (
              <p className="text-xs text-amber-700">
                문의 사유를 선택해야 저장할 수 있습니다.
              </p>
            )}
          {activeDraft.outcomeUnknown && !conflict && (
            <p className="text-xs text-amber-700">
              저장 결과를 알 수 없어 입력이 잠겼습니다. 같은 접수 ID로 다시
              확인해 주세요.
            </p>
          )}
          <Can
            run={useCreateCsIntake}
            fallback={
              <p className="text-xs text-amber-700">
                상담 쓰기와 주문 읽기 권한이 모두 있어야 접수를 저장할 수
                있습니다.
              </p>
            }
          >
            {activeDraft.outcomeUnknown ? (
              <button
                type="button"
                className="rounded-md border px-3 py-1 text-sm disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                disabled={sending || create.isPending || conflict}
                onClick={() => void retryUnknown()}
              >
                같은 접수 다시 확인
              </button>
            ) : (
              <button
                type="button"
                className="rounded-md border px-3 py-1 text-sm disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                disabled={
                  !activeDraft.initialStatus ||
                  !isCsContactReason(activeDraft.contactReason) ||
                  !activeDraft.subject.trim() ||
                  sending ||
                  create.isPending ||
                  conflict
                }
                onClick={() => void submit()}
              >
                CS 건 저장
              </button>
            )}
          </Can>
          {(activeDraft.outcomeUnknown || conflict) && (
            <div className="flex flex-wrap gap-2">
              <p className="w-full text-xs text-gray-600">
                접수 ID:{' '}
                <code className="break-all select-all">
                  {activeDraft.intakeId}
                </code>
              </p>
              {canCheckLinked ? (
                <button
                  type="button"
                  className="text-sm underline"
                  onClick={() => void checkLinked()}
                >
                  현재 주문의 연결 CS 건 확인
                </button>
              ) : (
                <p className="text-xs text-amber-700">
                  CS 건 읽기 권한이 있는 담당자가 확인할 수 있습니다. 접수 ID를
                  전달해 주세요.
                </p>
              )}
              {checkedLinked && canCheckLinked && (
                <>
                  <p className="text-xs text-amber-700">
                    연결된 건이 없는지 먼저 확인해 주세요. 이미 저장됐다면 두
                    건이 됩니다.
                  </p>
                  <button
                    type="button"
                    className="text-sm underline"
                    onClick={start}
                  >
                    새 접수 시작
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {message && (
        <p role="status" className="mt-2 text-sm">
          {message}
        </p>
      )}
      {saved && (
        <div className="mt-2 text-xs text-gray-600">
          <p>
            CS 건 ID:{' '}
            <code className="break-all select-all">{saved.caseId}</code>
          </p>
          {canCheckLinked ? (
            <button
              type="button"
              className="mt-1 underline"
              onClick={() => void checkLinked()}
            >
              연결된 CS 건 다시 확인
            </button>
          ) : (
            <p>CS 건 읽기 권한이 있는 담당자가 확인할 수 있습니다.</p>
          )}
        </div>
      )}
      {storageUnavailable && (
        <p role="alert" className="mt-2 text-xs text-amber-700">
          이 탭에서 접수를 보존할 수 없습니다. 저장 결과를 확인하기 전에는 창을
          닫지 마세요.
        </p>
      )}
    </section>
  );
}
