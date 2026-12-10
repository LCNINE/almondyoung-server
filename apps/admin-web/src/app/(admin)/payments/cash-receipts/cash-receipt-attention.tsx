'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Spinner } from '@/components/ui/spinner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Can } from '@/components/auth/can';
import { useUserNames, type UserInfo } from '@/hooks/use-user-names';
import {
  useCashReceiptAttention,
  useRetryCashReceipt,
} from '@/lib/services/wallet';
import type {
  CashReceiptAttentionItem,
  CashReceiptAttentionReason,
} from '@/lib/types/dto/wallet';
import { cn } from '@/lib/utils/ui';

type FilterKey = 'all' | 'rejected' | 'unknown' | 'mismatch';

const FILTERS: {
  key: FilterKey;
  label: string;
  reasons?: readonly CashReceiptAttentionReason[];
}[] = [
  { key: 'all', label: '전체' },
  {
    key: 'rejected',
    label: '효성이 거절',
    reasons: ['ISSUE_REJECTED', 'CANCEL_REJECTED'],
  },
  { key: 'unknown', label: '결과 모름', reasons: ['OUTCOME_UNKNOWN', 'CANCEL_UNKNOWN'] },
  {
    key: 'mismatch',
    label: '효성과 다름',
    reasons: ['STATUS_MISMATCH', 'ONLY_AT_HYOSUNG', 'AMOUNT_MISMATCH'],
  },
];

const REASON_TITLE: Record<CashReceiptAttentionReason, string> = {
  ISSUE_REJECTED: '효성이 발급을 거절했어요',
  CANCEL_REJECTED: '효성이 취소를 거절했어요',
  OUTCOME_UNKNOWN: '효성 발급 결과를 3일 넘게 확인하지 못했어요',
  CANCEL_UNKNOWN: '효성 취소 결과를 3일 넘게 확인하지 못했어요',
  STATUS_MISMATCH: '효성 기록과 상태가 달라요',
  REISSUE_PENDING: '발급 스위치가 켜지면 남은 금액으로 다시 발급해요',
  ONLY_AT_HYOSUNG: '효성에만 있는 영수증이에요',
  AMOUNT_MISMATCH: '받은 금액과 영수증 금액이 달라요',
};

const NOT_RESOLVED_MESSAGE = '아직 맞추는 중이에요. 잠시 뒤 다시 확인해 주세요.';
const PENDING_MESSAGE = '효성 결과를 기다리고 있어요. 10분 안에 다시 확인해요.';
const RETRY_FAILED_MESSAGE = '다시 맞추지 못했어요.';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const DAY_MS = 24 * 60 * 60 * 1000;

type RowNote = { message: string; replacementReceiptId?: string };

type ProcessState = 'auto' | 'switch-off' | 'button';

const rowKey = (item: CashReceiptAttentionItem) =>
  `${item.source}:${item.providerReceiptId}`;

const rowDomId = (key: string) => `cash-receipt-row-${key}`;

const won = (amount: number) => `${amount.toLocaleString('ko-KR')}원`;

const splitVat = (total: number) => {
  const vat = Math.round(total / 11);

  return { supply: total - vat, vat };
};

const paymentDay = (value: string | null) => {
  if (!value || !/^\d{8}$/.test(value)) return null;

  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];

  return { short: `${month}. ${day}.`, full: `${month}. ${day}. (${weekday})` };
};

const isToday = (date: Date) => date.toDateString() === new Date().toDateString();

const formatAttempt = (iso: string) => {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

  return isToday(date) ? `오늘 ${time}` : `${date.getMonth() + 1}. ${date.getDate()}. ${time}`;
};

const formatAudit = (iso: string) => {
  const date = new Date(iso);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  return isToday(date) ? `오늘 ${time}` : `${date.getMonth() + 1}. ${date.getDate()}. ${time}`;
};

const relativeAge = (iso: string) => {
  const elapsed = Date.now() - new Date(iso).getTime();
  const days = Math.floor(elapsed / DAY_MS);

  if (days >= 1) return `${days}일 전`;

  const hours = Math.floor(elapsed / (60 * 60 * 1000));

  return hours >= 1 ? `${hours}시간 전` : '방금';
};

const targetAmount = (item: CashReceiptAttentionItem) =>
  item.chargeAmount === null
    ? null
    : Math.max(0, item.chargeAmount - (item.refundedAmount ?? 0));

function readRetryError(error: unknown): {
  message: string;
  replacementReceiptId: string | null;
} {
  const fallback = error instanceof Error && error.message ? error.message : RETRY_FAILED_MESSAGE;
  const body =
    error && typeof error === 'object' && 'response' in error
      ? error.response
      : undefined;

  if (!body || typeof body !== 'object') {
    return { message: fallback, replacementReceiptId: null };
  }

  const message =
    'message' in body && typeof body.message === 'string' && body.message
      ? body.message
      : fallback;
  const replacementReceiptId =
    'replacementReceiptId' in body &&
    typeof body.replacementReceiptId === 'string'
      ? body.replacementReceiptId
      : null;

  return { message, replacementReceiptId };
}

function Cell({
  title,
  detail,
  wrap,
}: {
  title: string;
  detail?: string | null;
  wrap?: boolean;
}) {
  return (
    <div className={cn('flex flex-col', wrap && 'w-[240px] min-w-0')}>
      <span
        className={cn(
          'font-semibold text-[#111827]',
          wrap && 'whitespace-normal break-words',
        )}
      >
        {title}
      </span>
      {detail ? (
        <span
          className={cn(
            'text-xs text-[#6b7280]',
            wrap && 'whitespace-normal break-words',
          )}
        >
          {detail}
        </span>
      ) : null}
    </div>
  );
}

function receivedCell(item: CashReceiptAttentionItem) {
  const target = targetAmount(item);

  if (item.chargeAmount === null || target === null) return null;

  const refunded = item.refundedAmount ?? 0;

  return {
    title: won(target),
    detail: refunded > 0 ? `${won(item.chargeAmount)} 중 ${won(refunded)} 환불` : '환불 없음',
  };
}

function oursCell(item: CashReceiptAttentionItem) {
  if (!item.ours) return { title: '기록 없음', detail: '우리는 발급하지 않음' };

  const detail = item.reason === 'CANCEL_REJECTED' ? '취소 거절로 멈춤' : null;

  switch (item.ours.status) {
    case 'ISSUED':
      return { title: `${won(item.ours.amount)} 발급됨`, detail };
    case 'CANCELED':
      return { title: `${won(item.ours.amount)} 취소됨`, detail };
    case 'PENDING':
      return { title: '발급 결과 모름', detail };
    case 'FAILED':
      return { title: '발급 실패', detail: `영수증 ${item.providerReceiptId}` };
    default:
      return { title: item.ours.status, detail };
  }
}

function theirsCell(item: CashReceiptAttentionItem) {
  if (item.theirs) {
    const title =
      item.theirs.amount !== null
        ? `${won(item.theirs.amount)} ${item.theirs.status}`
        : item.theirs.status;
    const detail =
      item.reason === 'ONLY_AT_HYOSUNG'
        ? `${isToday(new Date(item.attentionAt)) ? '오늘 ' : ''}대사에서 발견`
        : item.reason === 'CANCEL_REJECTED' && item.theirs.status === '발급 완료'
          ? '취소 안 됨'
          : null;

    return { title, detail };
  }

  if (item.reason === 'ISSUE_REJECTED') return { title: '기록 없음', detail: null };

  if (item.reason === 'OUTCOME_UNKNOWN') return { title: '조회 실패', detail: null };

  return { title: '-', detail: null };
}

function reasonDetail(item: CashReceiptAttentionItem) {
  const target = targetAmount(item);

  switch (item.reason) {
    case 'OUTCOME_UNKNOWN':
    case 'CANCEL_UNKNOWN':
      return '효성 응답이 계속 끊겨요. 효성 장애인지 확인해 주세요.';
    case 'ONLY_AT_HYOSUNG':
      return '효성 자동 발급이 켜져 있을 수 있어요. 회원 발급 설정을 확인해 주세요.';
    case 'AMOUNT_MISMATCH':
    case 'CANCEL_REJECTED':
      return target !== null && target > 0 ? `${won(target)} 영수증만 남아야 해요.` : null;
    default:
      return null;
  }
}

function attemptCell(item: CashReceiptAttentionItem) {
  if (!item.lastAttemptAt) {
    return item.source === 'AUDIT'
      ? { title: formatAttempt(item.attentionAt), detail: '대사에서 발견' }
      : null;
  }

  return {
    title: formatAttempt(item.lastAttemptAt),
    detail: item.autoRetrying
      ? `${item.attemptCount}번 시도`
      : `${item.attemptCount}번 시도 후 멈춤`,
  };
}

function plannedChanges(item: CashReceiptAttentionItem): string[] | null {
  const target = targetAmount(item);

  if (target === null) return ['효성에서 취소됐으면 이 건을 닫아요.'];

  const issue = () => {
    const { supply, vat } = splitVat(target);

    return `${won(target)} 영수증을 새로 발급해요. (공급가 ${won(supply)}, 부가세 ${won(vat)})`;
  };
  const align = `${won(target)} 영수증 기록을 효성과 맞춰요.`;

  if (item.theirs?.status === '취소 완료') return target > 0 ? [issue()] : [align];

  if (item.theirs?.status !== '발급 완료' || item.theirs.amount === null) return null;

  if (item.theirs.amount === target) return [align];

  return [`${won(item.theirs.amount)} 영수증을 취소해요.`, ...(target > 0 ? [issue()] : [])];
}

function processState(
  item: CashReceiptAttentionItem,
  items: CashReceiptAttentionItem[]
): ProcessState {
  const receiptRow =
    item.source === 'AUDIT' && item.receiptId
      ? items.find(
          (row) =>
            row.source === 'RECEIPT' &&
            row.receiptId === item.receiptId &&
            row.reason === 'REISSUE_PENDING'
        )
      : undefined;
  const subject = receiptRow ?? item;

  if (subject.autoRetrying) return 'auto';

  return subject.reason === 'REISSUE_PENDING' ? 'switch-off' : 'button';
}

function RetryDialog({
  item,
  user,
  disabled,
  onConfirm,
}: {
  item: CashReceiptAttentionItem;
  user?: UserInfo;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const target = targetAmount(item);
  const who = user?.loginId || item.userId;
  const day = paymentDay(item.paymentDate);
  const changes = plannedChanges(item);

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="rounded-md bg-[#1c84c6] px-3.5 py-[7px] text-sm font-semibold text-white hover:bg-[#1c84c6]/90 disabled:opacity-50"
        >
          다시 맞추기
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-lg font-semibold">
            현금영수증을 다시 맞출까요?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm leading-relaxed text-[#6b7280]">
              {who || target !== null ? (
                <p>
                  {who ? (
                    <>
                      <b className="text-[#111827]">{who}</b> 회원의
                      {day ? ` ${day.short} 출금분이에요.` : ' 건이에요.'}{' '}
                    </>
                  ) : null}
                  {target !== null ? (
                    <>
                      받은 금액은 <b className="text-[#111827]">{won(target)}</b>
                      이에요.
                    </>
                  ) : null}
                </p>
              ) : null}
              {changes ? (
                <>
                  <p>효성에서 영수증을 다시 조회한 뒤 이렇게 맞춰요.</p>
                  <ol className="list-decimal space-y-0.5 pl-5">
                    {changes.map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ol>
                </>
              ) : (
                <p>효성에서 다시 조회한 뒤 받은 금액에 맞춰요.</p>
              )}
              <p>고객에게 돈이 오가지는 않아요. 영수증 기록만 바뀌어요.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-10 border-[#d1d5db] bg-white">
            아니요
          </AlertDialogCancel>
          <AlertDialogAction
            className="h-10 bg-[#1c84c6] font-semibold text-white hover:bg-[#1c84c6]/90"
            onClick={onConfirm}
          >
            네, 다시 맞출게요
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function CashReceiptAttention() {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [notes, setNotes] = useState<Record<string, RowNote>>({});
  const [focusReceiptId, setFocusReceiptId] = useState<string | null>(null);
  const { data, isLoading, isError } = useCashReceiptAttention();
  const retry = useRetryCashReceipt();

  const items = useMemo(() => data?.data ?? [], [data?.data]);
  const userIds = useMemo(
    () => [
      ...new Set(
        items.flatMap((item) => (item.userId ? [item.userId] : []))
      ),
    ],
    [items]
  );
  const userMap = useUserNames(userIds);
  const rowKeyOfReceipt = (receiptId: string | undefined | null) => {
    if (!receiptId) return null;

    const row =
      items.find((r) => r.source === 'RECEIPT' && r.receiptId === receiptId) ??
      items.find((r) => r.receiptId === receiptId);

    return row ? rowKey(row) : null;
  };
  const highlighted = rowKeyOfReceipt(focusReceiptId);

  const counts = Object.fromEntries(
    FILTERS.map((f) => [
      f.key,
      f.reasons
        ? items.filter((item) => f.reasons?.includes(item.reason)).length
        : items.length,
    ])
  );
  const activeReasons = FILTERS.find((f) => f.key === filter)?.reasons;
  const visibleItems = activeReasons
    ? items.filter((item) => activeReasons.includes(item.reason))
    : items;

  useEffect(() => {
    if (!highlighted) return;

    document.getElementById(rowDomId(highlighted))?.scrollIntoView?.({
      block: 'center',
      behavior: 'smooth',
    });
  }, [highlighted]);

  const showReceipt = (receiptId: string) => {
    setFilter('all');
    setFocusReceiptId(receiptId);
  };

  const handleRetry = async (item: CashReceiptAttentionItem) => {
    const key = rowKey(item);
    setNotes((prev) => {
      const next = { ...prev };
      delete next[key];

      return next;
    });
    setFocusReceiptId(null);

    try {
      const result = await retry.mutateAsync(item);

      if (result.outcome === 'done') {
        toast.success('다시 맞췄어요.');

        return;
      }

      const message = result.outcome === 'pending' ? PENDING_MESSAGE : NOT_RESOLVED_MESSAGE;

      setNotes((prev) => ({ ...prev, [key]: { message } }));
      toast.info(message);
    } catch (error) {
      const failure = readRetryError(error);
      const replacementReceiptId = failure.replacementReceiptId ?? undefined;

      setNotes((prev) => ({
        ...prev,
        [key]: { message: failure.message, replacementReceiptId },
      }));
      toast.error(failure.message);

      if (replacementReceiptId) showReceipt(replacementReceiptId);
    }
  };

  const oldest = items.reduce<string | null>(
    (min, item) => (min === null || item.attentionAt < min ? item.attentionAt : min),
    null
  );
  const summary: [string, string][] = [
    ['확인 필요', `${items.length}건`],
    ['가장 오래된 건', oldest ? relativeAge(oldest) : '-'],
    ['마지막 대사', data?.lastAuditAt ? formatAudit(data.lastAuditAt) : '-'],
  ];

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-6 border-b p-4">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">
            현금영수증 확인 필요 (효성 CMS)
          </h1>
          <p className="text-sm text-[#6b7280]">
            자동이체 출금분 현금영수증을 자동으로 맞추지 못한 건이에요.
          </p>
          <ol className="list-decimal pl-5 text-sm leading-[1.7] text-[#6b7280]">
            <li>사유와 효성 기록을 확인해 주세요.</li>
            <li>
              <b className="text-[#111827]">다시 맞추기</b>를 누르면 효성에서
              다시 조회한 뒤 받은 금액에 맞춰요.
            </li>
            <li>
              그래도 남으면 효성 온라인 창구에서 직접 발급·취소해 주세요. 다음
              날 대사에서 기록이 맞춰져요.
            </li>
          </ol>
        </div>
        <dl className="flex flex-wrap gap-2">
          {summary.map(([label, value]) => (
            <div
              key={label}
              className="min-w-32 rounded-lg border border-[#e5e7eb] px-4 py-3"
            >
              <dt className="text-xs text-[#6b7280]">{label}</dt>
              <dd className="mt-0.5 text-xl font-bold">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : isError ? (
        <p role="alert" className="p-8 text-center text-sm">
          목록을 불러오지 못했어요.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 border-b px-4 py-3">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={cn(
                  'h-8 rounded-full border px-3.5 text-sm',
                  filter === f.key
                    ? 'border-[#1c84c6] bg-[#1c84c6] text-white'
                    : 'border-[#d1d5db] bg-white text-[#111827]'
                )}
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label} <b>{counts[f.key]}</b>
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
              <thead className="bg-[#f9fafb] text-left text-xs font-semibold text-[#6b7280]">
                <tr>
                  <th className="px-3 py-2.5">로그인 아이디</th>
                  <th className="px-3 py-2.5">성명</th>
                  <th className="px-3 py-2.5">출금일</th>
                  <th className="px-3 py-2.5 text-right">받은 금액</th>
                  <th className="px-3 py-2.5">우리 기록</th>
                  <th className="px-3 py-2.5">효성 기록</th>
                  <th className="px-3 py-2.5">사유</th>
                  <th className="px-3 py-2.5">마지막 시도</th>
                  <th className="px-3 py-2.5 text-right">처리</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const key = rowKey(item);
                  const user = item.userId ? userMap[item.userId] : undefined;
                  const note = notes[key];
                  const received = receivedCell(item);
                  const ours = oursCell(item);
                  const theirs = theirsCell(item);
                  const attempt = attemptCell(item);
                  const state = processState(item, items);

                  return (
                    <tr
                      key={key}
                      id={rowDomId(key)}
                      data-highlighted={highlighted === key ? 'true' : undefined}
                      className={cn(
                        'border-t border-[#e5e7eb] align-top [&>td]:px-3 [&>td]:py-3.5',
                        highlighted === key && 'bg-muted'
                      )}
                    >
                      <td>
                        {item.userId ? (
                          <Link
                            href={`/customer-window/${item.userId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-[#1c84c6] hover:underline"
                          >
                            {user?.loginId || item.userId}
                          </Link>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td>{user?.username || '-'}</td>
                      <td>{paymentDay(item.paymentDate)?.full ?? '-'}</td>
                      <td className="text-right">
                        {received ? (
                          <div className="flex flex-col items-end">
                            <span className="font-semibold text-[#111827]">{received.title}</span>
                            <span className="text-xs text-[#6b7280]">{received.detail}</span>
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td>
                        <Cell title={ours.title} detail={ours.detail} />
                      </td>
                      <td>
                        <Cell title={theirs.title} detail={theirs.detail} />
                      </td>
                      <td className="max-w-[240px]">
                        <Cell
                          wrap
                          title={REASON_TITLE[item.reason]}
                          detail={reasonDetail(item)}
                        />
                      </td>
                      <td>
                        {attempt ? <Cell title={attempt.title} detail={attempt.detail} /> : '-'}
                      </td>
                      <td className="text-right">
                        <div className="flex flex-col items-end">
                          {state === 'auto' ? (
                            <>
                              <span className="font-semibold text-[#374151]">자동 재시도 중</span>
                              <span className="text-xs text-[#6b7280]">10분마다</span>
                            </>
                          ) : state === 'switch-off' ? (
                            <>
                              <span className="font-semibold text-[#374151]">발급이 꺼져 있어요</span>
                              <span className="text-xs text-[#6b7280]">켜면 자동으로 발급해요</span>
                            </>
                          ) : (
                            <Can run={useRetryCashReceipt}>
                              <RetryDialog
                                item={item}
                                user={user}
                                disabled={retry.isPending}
                                onConfirm={() => handleRetry(item)}
                              />
                            </Can>
                          )}
                          {note ? (
                            <div className="mt-1 flex w-[220px] flex-col items-end gap-0.5 text-xs text-[#6b7280]">
                              <span className="whitespace-normal break-words text-right">
                                {note.message}
                              </span>
                              {note.replacementReceiptId &&
                              rowKeyOfReceipt(note.replacementReceiptId) ? (
                                <button
                                  type="button"
                                  className="underline"
                                  onClick={() =>
                                    note.replacementReceiptId &&
                                    showReceipt(note.replacementReceiptId)
                                  }
                                >
                                  대신한 영수증 보기
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleItems.length === 0 && (
              <p className="p-8 text-center text-sm text-[#6b7280]">
                이 조건의 건이 없어요.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
