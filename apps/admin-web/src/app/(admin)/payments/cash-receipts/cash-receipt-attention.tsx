'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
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
  { key: 'unknown', label: '결과 모름', reasons: ['OUTCOME_UNKNOWN'] },
  {
    key: 'mismatch',
    label: '효성과 다름',
    reasons: ['STATUS_MISMATCH', 'ONLY_AT_HYOSUNG', 'AMOUNT_MISMATCH'],
  },
];

const REASON_LABEL: Record<CashReceiptAttentionReason, string> = {
  ISSUE_REJECTED: '발급 거절',
  CANCEL_REJECTED: '취소 거절',
  OUTCOME_UNKNOWN: '결과 모름',
  STATUS_MISMATCH: '상태 다름',
  REISSUE_PENDING: '재발급 대기',
  ONLY_AT_HYOSUNG: '효성에만 있음',
  AMOUNT_MISMATCH: '금액 다름',
};

const OURS_STATUS_LABEL: Record<string, string> = {
  PENDING: '결과 기다림',
  ISSUED: '발급',
  CANCELED: '취소',
  FAILED: '실패',
};

const NOT_RESOLVED_MESSAGE = '아직 맞추는 중이에요. 잠시 뒤 다시 확인해 주세요.';
const RETRY_FAILED_MESSAGE = '다시 맞추지 못했어요.';

type RowNote = { message: string; replacementKey?: string };

const rowKey = (item: CashReceiptAttentionItem) =>
  `${item.source}:${item.providerReceiptId}`;

const rowDomId = (key: string) => `cash-receipt-row-${key}`;

const won = (amount: number) => `${amount.toLocaleString('ko-KR')}원`;

const formatPaymentDate = (value: string | null) =>
  value && /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : '-';

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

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

function Status({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="flex flex-col">
      <span className="font-semibold text-gray-800">{title}</span>
      {detail ? (
        <span className="text-xs text-muted-foreground">{detail}</span>
      ) : null}
    </div>
  );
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
  const refunded = item.refundedAmount ?? 0;

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          size="sm"
          disabled={disabled}
          className="bg-[#1c84c6] text-white hover:bg-[#1c84c6]/90"
        >
          다시 맞추기
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>현금영수증을 다시 맞출까요?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              {who ? (
                <p>
                  <span className="font-semibold text-foreground">{who}</span>{' '}
                  회원의 {formatPaymentDate(item.paymentDate)} 출금분이에요.
                </p>
              ) : null}
              {item.chargeAmount !== null && target !== null ? (
                <>
                  <p>받은 금액은 {won(item.chargeAmount)}이에요.</p>
                  {refunded > 0 ? (
                    <p>
                      환불 {won(refunded)}을 빼고{' '}
                      <span className="font-semibold text-foreground">
                        {won(target)}
                      </span>
                      으로 맞춰요.
                    </p>
                  ) : (
                    <p>
                      영수증을{' '}
                      <span className="font-semibold text-foreground">
                        {won(target)}
                      </span>
                      으로 맞춰요.
                    </p>
                  )}
                </>
              ) : (
                <p>우리 출금 기록이 없어요. 효성에서 취소됐는지 확인해요.</p>
              )}
              <p>
                우리 기록은{' '}
                {item.ours
                  ? `${OURS_STATUS_LABEL[item.ours.status] ?? item.ours.status} ${won(item.ours.amount)}`
                  : '없음'}
                , 효성 기록은{' '}
                {item.theirs
                  ? `${item.theirs.status}${item.theirs.amount !== null ? ` ${won(item.theirs.amount)}` : ''}`
                  : '조회 전'}
                이에요.
              </p>
              <p>효성에서 다시 조회한 뒤 맞춰요.</p>
              <p className="font-semibold text-foreground">
                고객에게 돈이 오가지는 않아요. 영수증 기록만 바뀌어요.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>다시 맞추기</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function CashReceiptAttention() {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [notes, setNotes] = useState<Record<string, RowNote>>({});
  const [highlighted, setHighlighted] = useState<string | null>(null);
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

  const showRow = (key: string) => {
    setFilter('all');
    setHighlighted(key);
  };

  const handleRetry = async (item: CashReceiptAttentionItem) => {
    const key = rowKey(item);
    setNotes((prev) => {
      const next = { ...prev };
      delete next[key];

      return next;
    });
    setHighlighted(null);

    try {
      const result = await retry.mutateAsync(item);

      if (result.resolved) {
        toast.success('다시 맞췄어요.');

        return;
      }

      setNotes((prev) => ({ ...prev, [key]: { message: NOT_RESOLVED_MESSAGE } }));
      toast.info(NOT_RESOLVED_MESSAGE);
    } catch (error) {
      const failure = readRetryError(error);
      const replacement = failure.replacementReceiptId
        ? items.find((row) => row.receiptId === failure.replacementReceiptId)
        : undefined;
      const replacementKey = replacement ? rowKey(replacement) : undefined;

      setNotes((prev) => ({
        ...prev,
        [key]: { message: failure.message, replacementKey },
      }));
      toast.error(failure.message);

      if (replacementKey) showRow(replacementKey);
    }
  };

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-6 border-b p-4">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">
            현금영수증 확인 필요 (효성 CMS)
          </h1>
          <ul className="space-y-0.5 text-sm text-muted-foreground">
            <li>효성 CMS 출금분 현금영수증 중 자동으로 끝내지 못한 건이에요.</li>
            <li>결과 모름은 10분마다 자동으로 다시 확인해요.</li>
            <li>그 밖의 건은 원인을 고친 뒤 다시 맞추기를 눌러 주세요.</li>
          </ul>
        </div>
        <p className="whitespace-nowrap text-xs text-muted-foreground">
          {data?.lastAuditAt
            ? `효성 대사 ${formatTime(data.lastAuditAt)}`
            : '효성 대사 기록 없음'}
        </p>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : isError ? (
        <p role="alert" className="p-8 text-center text-sm">
          목록을 불러오지 못했어요.
        </p>
      ) : items.length === 0 ? (
        <p className="p-8 text-center text-sm text-muted-foreground">
          확인할 현금영수증이 없어요.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 border-b px-4 py-3">
            {FILTERS.map((f) => (
              <Button
                key={f.key}
                size="sm"
                variant="outline"
                className={cn(
                  'h-8 rounded-full',
                  filter === f.key &&
                    'border-[#1c84c6] bg-[#1c84c6] text-white hover:bg-[#1c84c6]/90 hover:text-white'
                )}
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label} <span className="font-semibold">{counts[f.key]}</span>
              </Button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="p-3">로그인 아이디</th>
                  <th className="p-3">성명</th>
                  <th className="p-3">출금일</th>
                  <th className="p-3">받은 금액</th>
                  <th className="p-3">우리 기록</th>
                  <th className="p-3">효성 기록</th>
                  <th className="p-3">사유</th>
                  <th className="p-3">마지막 시도</th>
                  <th className="p-3">처리</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const key = rowKey(item);
                  const user = item.userId ? userMap[item.userId] : undefined;
                  const note = notes[key];
                  const refunded = item.refundedAmount ?? 0;

                  return (
                    <tr
                      key={key}
                      id={rowDomId(key)}
                      data-highlighted={highlighted === key ? 'true' : undefined}
                      className={cn(
                        'border-t align-top',
                        highlighted === key && 'bg-muted'
                      )}
                    >
                      <td className="p-3">
                        {item.userId ? (
                          <Link
                            href={`/customer-window/${item.userId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-medium text-primary hover:underline"
                          >
                            {user?.loginId || item.userId}
                          </Link>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="p-3">{user?.username || '-'}</td>
                      <td className="p-3">{formatPaymentDate(item.paymentDate)}</td>
                      <td className="p-3">
                        {item.chargeAmount !== null ? (
                          <Status
                            title={won(item.chargeAmount)}
                            detail={refunded > 0 ? `환불 ${won(refunded)}` : undefined}
                          />
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="p-3">
                        {item.ours ? (
                          <Status
                            title={OURS_STATUS_LABEL[item.ours.status] ?? item.ours.status}
                            detail={won(item.ours.amount)}
                          />
                        ) : (
                          <span className="text-muted-foreground">없음</span>
                        )}
                      </td>
                      <td className="p-3">
                        {item.theirs ? (
                          <Status
                            title={item.theirs.status}
                            detail={item.theirs.amount !== null ? won(item.theirs.amount) : undefined}
                          />
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="p-3">
                        <Status
                          title={REASON_LABEL[item.reason] ?? item.reason}
                          detail={item.reasonMessage ?? undefined}
                        />
                      </td>
                      <td className="p-3">
                        {item.lastAttemptAt ? (
                          <Status
                            title={formatTime(item.lastAttemptAt)}
                            detail={`${item.attemptCount}회`}
                          />
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="p-3">
                        {item.autoRetrying ? (
                          <Status title="자동 재시도 중" detail="10분마다" />
                        ) : item.reason === 'REISSUE_PENDING' ? (
                          <Status title="발급 스위치 꺼짐" detail="켜지면 다시 발급해요" />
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
                          <div className="mt-1 flex flex-col items-start gap-0.5 text-xs text-muted-foreground">
                            <span>{note.message}</span>
                            {note.replacementKey ? (
                              <button
                                type="button"
                                className="underline"
                                onClick={() =>
                                  note.replacementKey && showRow(note.replacementKey)
                                }
                              >
                                대신한 영수증 보기
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleItems.length === 0 && (
              <p className="p-8 text-center text-sm text-muted-foreground">
                이 조건의 건이 없어요.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
