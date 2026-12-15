'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCan } from '@/hooks/use-permission';
import type {
  ConsignmentHandoverMethod,
  ConsignmentHandoverRecord,
  ConsignmentShipmentSummary,
  ConsignmentWaybillPage,
  ConsignmentWaybillQuery,
  ConsignmentWaybillRow,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  useConsignmentHolders,
  useConsignmentWaybills,
  useRecordConsignmentHandover,
  useRecordConsignmentRevocation,
} from '@/lib/services/orders/carrier-tracking';
import { useStaffNames } from '@/lib/services/users/queries';
import { cn } from '@/lib/utils';
import {
  HANDOVER_METHODS,
  PAGE_SIZE,
  attentionText,
  defaultPeriod,
  dispatchedText,
  groupByShipment,
  handoverCount,
  handoverRecordText,
  handoverStateBadge,
  handoverTargetIds,
  handoverText,
  holderErrorText,
  mixedText,
  numberText,
  orderNosText,
  periodQuery,
  pickupText,
  rangeText,
  recordFailure,
  shortId,
  waybillErrorText,
  type HandoverTone,
} from '../display';
import {
  loadPendingRecords,
  recordStorageKey,
  type PendingRecord,
  type RecordBody,
} from '../record-recovery';

interface Submitted extends ConsignmentWaybillQuery {
  holderName: string;
  fromDate: string;
  toDate: string;
}

export default function ConsignmentWaybillsTemplate() {
  const holderAccess = useCan(['inventory.stock.read']);
  const holderAccessState =
    holderAccess.status === 'ready'
      ? holderAccess.allowed
        ? 'allowed'
        : 'denied'
      : holderAccess.status;
  const canReadHolders = holderAccessState === 'allowed';
  const holders = useConsignmentHolders(canReadHolders);

  const [initial] = useState(() => defaultPeriod(new Date()));
  const [holderId, setHolderId] = useState('');
  const [fromDate, setFromDate] = useState(initial.fromDate);
  const [toDate, setToDate] = useState(initial.toDate);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);

  const query = useMemo<ConsignmentWaybillQuery | null>(
    () =>
      submitted && {
        holderId: submitted.holderId,
        from: submitted.from,
        to: submitted.to,
        limit: submitted.limit,
        offset: submitted.offset,
        needsCheck: submitted.needsCheck,
      },
    [submitted]
  );
  const waybills = useConsignmentWaybills(query);
  // 결과를 모르는 기록 요청 — 목록을 다시 못 불러오거나 새로고침해도 같은 키·같은 본문으로 다시 보낼 수 있게
  // 화면 최상위와 sessionStorage 에 둔다
  const [unanswered, setUnanswered] = useState<Record<string, PendingRecord>>(
    {}
  );
  const [unreadable, setUnreadable] = useState(0);
  const submittedHolderId = submitted?.holderId ?? null;
  useEffect(() => {
    if (submittedHolderId === null) return;
    try {
      const loaded = loadPendingRecords(
        window.sessionStorage,
        submittedHolderId
      );
      setUnanswered(loaded.records);
      setUnreadable(loaded.unreadable);
    } catch {
      setUnanswered({});
      setUnreadable(1);
    }
  }, [submittedHolderId]);
  const pending: PendingRecords = {
    get: (key) => unanswered[key],
    save: (key, value) => {
      if (submittedHolderId === null) return false;
      try {
        window.sessionStorage.setItem(
          recordStorageKey(submittedHolderId, key),
          JSON.stringify(value)
        );
        return true;
      } catch {
        return false;
      }
    },
    markUnknown: (key, value) =>
      setUnanswered((prev) => ({ ...prev, [key]: value })),
    clear: (key) => {
      if (submittedHolderId !== null) {
        try {
          window.sessionStorage.removeItem(
            recordStorageKey(submittedHolderId, key)
          );
        } catch {
          // 지우지 못하면 다음 조회 때 «같은 내용으로 다시 확인»이 다시 나온다 — 같은 키라 두 번 남지 않는다
        }
      }
      setUnanswered((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
  };

  const holderList = holders.data?.data ?? [];

  const onSearch = () => {
    if (!holderId) {
      setFormError('화주를 골라 주세요.');
      return;
    }

    const period = periodQuery(fromDate, toDate);

    if (!period.ok) {
      setFormError(period.message);
      return;
    }

    setFormError(null);

    // 같은 조건을 다시 누르면 키가 같아 새로 읽지 않는다 — 지금 값을 다시 받는다
    if (
      submitted &&
      submitted.holderId === holderId &&
      submitted.from === period.from &&
      submitted.to === period.to &&
      submitted.needsCheck === needsCheck &&
      submitted.offset === 0
    ) {
      void waybills.refetch();
      return;
    }

    setSubmitted({
      holderId,
      holderName: holderList.find((h) => h.id === holderId)?.name ?? '',
      from: period.from,
      to: period.to,
      fromDate,
      toDate,
      limit: PAGE_SIZE,
      offset: 0,
      needsCheck,
    });
  };

  const goTo = (offset: number) =>
    setSubmitted((prev) => prev && { ...prev, offset });

  return (
    <div className="flex flex-col gap-4 p-5">
      <div>
        <h1 className="text-xl font-bold">위탁 송장 조회</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          위탁 화주 상품을 우리 창고에서 출고한 상자의 송장번호예요. 업체에
          알려도 되는 것은 «현재 번호»뿐이고, 택배사 접수를 아직 확인하지 못한
          번호는 «접수 미확인»으로 보여요.
        </p>
      </div>

      <section
        aria-label="조회 조건"
        className="flex flex-wrap items-end gap-3 rounded-md border p-4"
      >
        <div className="flex min-w-[14rem] flex-col gap-1">
          <Label htmlFor="consignment-holder">화주</Label>
          <HolderPicker
            access={holderAccessState}
            isPending={holders.isPending}
            error={holders.isError ? holders.error : null}
            holders={holderList}
            total={holders.data?.total ?? 0}
            value={holderId}
            onChange={setHolderId}
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="consignment-from">출고일 시작</Label>
          <Input
            id="consignment-from"
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="consignment-to">출고일 끝</Label>
          <Input
            id="consignment-to"
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
        </div>

        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            checked={needsCheck}
            onChange={(e) => setNeedsCheck(e.target.checked)}
          />
          다시 확인할 상자만
          <span className="text-xs text-muted-foreground">
            (번호가 바뀌었거나 현재 번호가 없는 상자)
          </span>
        </label>

        <Button
          onClick={onSearch}
          disabled={!canReadHolders || waybills.isFetching}
        >
          조회
        </Button>

        {formError && (
          <p role="alert" className="w-full text-sm text-red-600">
            {formError}
          </p>
        )}
      </section>

      {submitted === null ? (
        <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">
          화주와 출고 기간을 고른 뒤 «조회»를 눌러 주세요.
        </p>
      ) : (
        <section aria-label="조회 결과" className="flex flex-col gap-3">
          {unreadable > 0 && (
            <p role="alert" className="text-sm text-amber-800">
              이전 기록 요청의 키를 읽을 수 없어요. 다시 기록하기 전에 상자의
              전달 상태로 이미 남았는지 확인해 주세요.
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            {submitted.holderName || '고른 화주'} · {submitted.fromDate} ~{' '}
            {submitted.toDate} 출고
            {submitted.needsCheck && ' · 다시 확인할 상자만'}
          </p>

          {waybills.isError ? (
            <>
              <p role="alert" className="text-sm text-red-600">
                {waybillErrorText(waybills.error)}
              </p>
              {Object.keys(unanswered).length > 0 && (
                <p role="alert" className="text-sm text-amber-800">
                  결과를 모르는 기록이 있어요. 목록을 다시 불러오면 같은
                  내용으로 다시 확인할 수 있어요.
                </p>
              )}
            </>
          ) : waybills.isPending ? (
            <p className="text-sm text-muted-foreground">불러오는 중…</p>
          ) : (
            <WaybillResult
              holderId={submitted.holderId}
              pending={pending}
              page={waybills.data}
              needsCheck={submitted.needsCheck}
              refreshing={waybills.isFetching}
              onFirst={() => goTo(0)}
              onPrev={() =>
                goTo(Math.max(0, submitted.offset - submitted.limit))
              }
              onNext={() => goTo(submitted.offset + submitted.limit)}
            />
          )}
        </section>
      )}
    </div>
  );
}

function HolderPicker({
  access,
  isPending,
  error,
  holders,
  total,
  value,
  onChange,
}: {
  access: 'allowed' | 'denied' | 'loading' | 'error';
  isPending: boolean;
  error: unknown;
  holders: { id: string; name: string }[];
  total: number;
  value: string;
  onChange: (id: string) => void;
}) {
  if (access === 'loading') {
    return <p className="text-sm text-muted-foreground">권한 확인 중…</p>;
  }

  if (access === 'error') {
    return (
      <p className="text-sm text-red-600">
        권한을 확인하지 못했어요. 새로고침해 주세요.
      </p>
    );
  }

  if (access === 'denied') {
    return (
      <p className="text-sm text-red-600">
        화주 목록을 볼 권한(재고 조회)이 없어요. 관리자에게 권한을 요청해
        주세요.
      </p>
    );
  }

  if (error) {
    return <p className="text-sm text-red-600">{holderErrorText(error)}</p>;
  }

  if (isPending) {
    return <p className="text-sm text-muted-foreground">화주 불러오는 중…</p>;
  }

  if (holders.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        등록된 위탁 화주가 없어요.
      </p>
    );
  }

  return (
    <>
      <select
        id="consignment-holder"
        className="h-9 rounded-md border bg-background px-2 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">화주 고르기</option>
        {holders.map((holder) => (
          <option key={holder.id} value={holder.id}>
            {holder.name}
          </option>
        ))}
      </select>

      {total > holders.length && (
        <span className="text-xs text-muted-foreground">
          앞 {holders.length}곳만 보여요.
        </span>
      )}
    </>
  );
}

/** 복사해 둔 번호 — 업체에 알렸으면 이 출고들로 «알렸음»을 남긴다 */
interface Copied {
  dispatchAttemptIds: string[];
  label: string;
}

function WaybillResult({
  holderId,
  pending,
  page,
  needsCheck,
  refreshing,
  onFirst,
  onPrev,
  onNext,
}: {
  holderId: string;
  pending: PendingRecords;
  page: ConsignmentWaybillPage;
  /** 서버가 기간 전체에서 다시 확인할 상자만 골라 준 쪽이다 */
  needsCheck: boolean;
  /** 다시 불러오는 동안 보이는 목록은 이전 값이다 — 그 번호를 업체 목록으로 복사하지 않는다 */
  refreshing: boolean;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const groups = groupByShipment(page);
  const count = groups.length + page.mixed.length;
  const current = handoverCount(page);
  const changed = page.shipments.filter(
    (s) => s.attention === 'number_changed'
  ).length;
  const [copied, setCopied] = useState<Copied | null>(null);
  // 기록을 보내는 중이거나 결과를 모르면 복사 목록을 바꾸지 않는다
  const [recordBusy, setRecordBusy] = useState(false);
  const handoverPending = pending.get(HANDOVER_RECORD) !== undefined;
  const recordLocked = recordBusy || handoverPending;

  const staffAccess = useCan(['iam.staff_name.read']);
  const recorders = page.shipments.flatMap((s) => {
    const record = shownRecord(s);
    return record ? [record.recordedBy] : [];
  });
  const staffNames = useStaffNames(recorders, {
    enabled: staffAccess.status === 'ready' && staffAccess.allowed,
  });
  const nameOf = (id: string) => staffNames.data?.get(id) ?? '';

  async function copyLines(
    text: string,
    next: Copied,
    message: string
  ): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(next);
      toast.success(message);
    } catch {
      toast.error('복사하지 못했어요. 목록에서 번호를 직접 옮겨 주세요.');
    }
  }

  const copyHandover = () =>
    copyLines(
      handoverText(page),
      {
        dispatchAttemptIds: handoverTargetIds(page),
        label: `이 쪽 현재 번호 ${current}건`,
      },
      `현재 번호 ${current}건을 복사했어요.`
    );

  const copyOne = (summary: ConsignmentShipmentSummary) => {
    const one = {
      rows: page.rows,
      shipments: [summary],
    };
    return copyLines(
      handoverText(one),
      {
        dispatchAttemptIds: handoverTargetIds(one),
        label: `${orderNosText(summary.orderNos)} 지금 번호`,
      },
      `${orderNosText(summary.orderNos)}의 지금 번호를 복사했어요.`
    );
  };

  if (page.total === 0) {
    return (
      <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">
        {needsCheck
          ? '이 기간에 다시 확인할 상자가 없어요.'
          : '이 기간에 출고한 상자가 없어요.'}
      </p>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">
          {rangeText(page.total, page.offset, count)}
        </span>

        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={current === 0 || refreshing || recordLocked}
            onClick={copyHandover}
          >
            이 쪽 현재 번호 {current}건 복사
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page.offset === 0}
            onClick={onPrev}
          >
            이전
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page.offset + page.limit >= page.total}
            onClick={onNext}
          >
            다음
          </Button>
        </div>
      </div>

      {(copied || handoverPending) && (
        <Can run={useRecordConsignmentHandover}>
          <HandoverRecordBar
            holderId={holderId}
            copied={copied}
            pending={pending}
            onBusyChange={setRecordBusy}
            onDone={() => setCopied(null)}
          />
        </Can>
      )}

      {count === 0 && (
        <div className="rounded-md border p-6 text-center text-sm text-muted-foreground">
          <p>이 쪽에는 상자가 없어요. 그사이 목록이 줄었을 수 있어요.</p>
          <Button size="sm" variant="link" onClick={onFirst}>
            첫 쪽으로
          </Button>
        </div>
      )}

      {changed > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          이 쪽에 번호가 바뀐 상자가 {changed}개 있어요. 옛 번호를 이미 업체에
          알렸다면 현재 번호로 정정해 주세요.
          {!needsCheck &&
            ' 다른 쪽까지 찾으려면 «다시 확인할 상자만»을 켜고 조회해 주세요.'}
        </p>
      )}

      {page.mixed.length > 0 && (
        <div
          role="note"
          className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <p className="font-medium">
            이 쪽의 상자 {page.mixed.length}개는 목록에서 뺐어요 — 다른 상품이
            함께 들어 있어 이 화주 송장으로만 볼 수 없어요.
            {needsCheck &&
              ' 이 상자들도 번호가 바뀌었거나 현재 번호가 없어요 — 복사 목록에 들지 않으니 업체에 따로 알렸는지 확인해 주세요.'}{' '}
            상자 번호로 찾아 확인해 주세요.
          </p>
          <ul className="mt-1 list-disc pl-5">
            {page.mixed.map((item) => (
              <li key={item.shipmentId}>
                상자 {shortId(item.shipmentId)} · {mixedText(item)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="flex flex-col gap-2">
        {groups.map(({ summary, attempts }) => {
          const notice = attentionText(summary.attention);
          const badge = handoverStateBadge(summary.handover);
          const record = shownRecord(summary);

          return (
            <li key={summary.shipmentId} className="rounded-md border">
              <header className="flex items-baseline justify-between border-b bg-muted/40 px-3 py-1.5 text-sm">
                <span>
                  <span className="font-medium">
                    {orderNosText(summary.orderNos)}
                  </span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    상자 {shortId(summary.shipmentId)}
                  </span>
                </span>
                {notice && (
                  <span
                    className={cn(
                      'text-xs',
                      summary.attention === 'number_changed'
                        ? 'text-amber-800'
                        : 'text-red-600'
                    )}
                  >
                    {notice}
                  </span>
                )}
              </header>
              {(badge || record) && (
                <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs">
                  {badge && (
                    <span
                      className={cn(
                        'rounded border px-2 py-0.5 font-medium',
                        TONE[badge.tone]
                      )}
                    >
                      {badge.label}
                    </span>
                  )}
                  {record && (
                    <span className="text-muted-foreground">
                      {summary.handover.state === 'correction_needed' ||
                      summary.handover.state === 'handed_number_invalid'
                        ? '옛 번호 · '
                        : ''}
                      {handoverRecordText(record, nameOf(record.recordedBy))}
                    </span>
                  )}
                  {summary.handover.state === 'correction_needed' && (
                    <Can run={useRecordConsignmentHandover}>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        disabled={refreshing || recordLocked}
                        onClick={() => void copyOne(summary)}
                      >
                        지금 번호 복사
                      </Button>
                    </Can>
                  )}
                </div>
              )}
              {summary.handover.state === 'handed_number_invalid' && (
                <Can run={useRecordConsignmentRevocation}>
                  <RevocationRecord
                    holderId={holderId}
                    shipmentId={summary.shipmentId}
                    pending={pending}
                  />
                </Can>
              )}
              <ul className="divide-y">
                {attempts.map((row) => (
                  <WaybillLine key={row.dispatchAttemptId} row={row} />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const TONE: Record<HandoverTone, string> = {
  muted: 'border-border bg-muted text-muted-foreground',
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warn: 'border-amber-200 bg-amber-50 text-amber-800',
  danger: 'border-red-200 bg-red-50 text-red-700',
};

/** 상자마다 보일 기록 — 알렸으면 그 기록, 옛 번호만 알렸으면 옛 기록, 무효를 알렸으면 그 무효 알림 */
function shownRecord(
  summary: ConsignmentShipmentSummary
): ConsignmentHandoverRecord | null {
  const h = summary.handover;
  if (h.state === 'handed' || h.state === 'revoked') return h.last;
  if (h.state === 'correction_needed' || h.state === 'handed_number_invalid')
    return h.lastOld;
  return null;
}

const HANDOVER_RECORD = 'handover';
const revocationRecord = (shipmentId: string) => `revocation:${shipmentId}`;

/** 결과를 모르는 기록 — 처음 보낸 본문·키·문구를 그대로 들고 있다 */
interface PendingRecords {
  get: (key: string) => PendingRecord | undefined;
  /** 보내기 전에 보관한다. 못 하면 보내지 않는다 */
  save: (key: string, value: PendingRecord) => boolean;
  markUnknown: (key: string, value: PendingRecord) => void;
  clear: (key: string) => void;
}

/**
 * 고른 수단으로 기록을 보낸다. 본문은 처음 누를 때 한 번 만들어 키와 함께 둔다 — 응답을 못 받으면
 * 그 본문·키 그대로 다시 보내므로 서버가 처음 결과를 돌려주고 두 번 남지 않는다.
 */
function RecordAction({
  recordKey,
  pending,
  title,
  actionLabel,
  buildBody,
  label,
  send,
  onBusyChange,
  onDone,
}: {
  recordKey: string;
  pending: PendingRecords;
  title: string;
  actionLabel: string;
  /** null 이면 보낼 것이 없다 */
  buildBody: (method: ConsignmentHandoverMethod) => RecordBody | null;
  label: string;
  send: (body: RecordBody, idempotencyKey: string) => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
  onDone?: () => void;
}) {
  const id = useId();
  const [method, setMethod] = useState<ConsignmentHandoverMethod | ''>('');
  const [rejected, setRejected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const unanswered = pending.get(recordKey);

  const markBusy = (next: boolean) => {
    setBusy(next);
    onBusyChange?.(next);
  };

  const run = async (request: PendingRecord) => {
    setRejected(null);
    if (!pending.save(recordKey, request)) {
      setRejected(
        '기록 키를 보관하지 못해 기록을 시작하지 않았어요. 브라우저 저장 공간을 확인해 주세요.'
      );
      return;
    }
    markBusy(true);
    try {
      const message = await send(request.body, request.idempotencyKey);
      pending.clear(recordKey);
      toast.success(message);
      onDone?.();
    } catch (error) {
      const failure = recordFailure(error);
      if (failure.kind === 'unknown') {
        pending.markUnknown(recordKey, request);
      } else {
        pending.clear(recordKey);
        setRejected(failure.message);
      }
    } finally {
      markBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
      <span>{unanswered ? unanswered.label : title}</span>
      {unanswered ? (
        <>
          <span role="alert" className="text-amber-800">
            기록됐는지 확인하지 못했어요. 같은 내용으로 다시 보내면 한 번만
            남아요.
          </span>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              // 처음 보낸 본문·키 그대로
              void run(unanswered)
            }
          >
            같은 내용으로 다시 확인
          </Button>
        </>
      ) : (
        <>
          <Label htmlFor={id} className="text-xs text-muted-foreground">
            알린 수단
          </Label>
          <select
            id={id}
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={method}
            disabled={busy}
            onChange={(e) =>
              setMethod(
                HANDOVER_METHODS.find((m) => m.value === e.target.value)
                  ?.value ?? ''
              )
            }
          >
            <option value="">고르기</option>
            {HANDOVER_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={busy || method === ''}
            onClick={() => {
              if (method === '') return;
              const body = buildBody(method);
              if (body)
                void run({
                  body,
                  idempotencyKey: crypto.randomUUID(),
                  label,
                  at: Date.now(),
                });
            }}
          >
            {actionLabel}
          </Button>
        </>
      )}
      {rejected && (
        <p role="alert" className="w-full text-sm text-red-600">
          {rejected}
        </p>
      )}
    </div>
  );
}

function HandoverRecordBar({
  holderId,
  copied,
  pending,
  onBusyChange,
  onDone,
}: {
  holderId: string;
  copied: Copied | null;
  pending: PendingRecords;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const record = useRecordConsignmentHandover();
  const title = `복사한 ${copied?.label ?? '번호'}을 업체에 알렸으면 기록해 주세요.`;

  return (
    <section
      aria-label="업체에 알렸음 기록"
      className="rounded-md border border-sky-200 bg-sky-50"
    >
      <RecordAction
        recordKey={HANDOVER_RECORD}
        pending={pending}
        title={title}
        label={title}
        actionLabel="복사한 번호를 알렸음으로 기록"
        onBusyChange={onBusyChange}
        onDone={onDone}
        buildBody={(method) =>
          copied && {
            kind: 'handover',
            request: {
              holderId,
              dispatchAttemptIds: copied.dispatchAttemptIds,
              method,
            },
          }
        }
        send={async (body, idempotencyKey) => {
          if (body.kind !== 'handover') throw new Error('다른 기록의 본문');
          const result = await record.mutateAsync({
            request: body.request,
            idempotencyKey,
          });
          return result.previouslyRecorded.length > 0
            ? `${result.recorded}건을 기록했어요. 같은 번호를 먼저 기록한 사람이 있어요 — 상자의 기록을 확인해 주세요.`
            : `${result.recorded}건을 알렸음으로 기록했어요.`;
        }}
      />
    </section>
  );
}

/**
 * 지금 번호가 없는데 옛 번호를 알린 상자 — 업체에 그 번호가 무효라고 알렸음을 남긴다(택배사 접수 취소와는 별개).
 * 서버는 이 상자에서 알렸고 아직 무효 알림이 없는 옛 번호 전부에 남긴다.
 */
function RevocationRecord({
  holderId,
  shipmentId,
  pending,
}: {
  holderId: string;
  shipmentId: string;
  pending: PendingRecords;
}) {
  const revoke = useRecordConsignmentRevocation();
  const title =
    '이 상자에서 업체에 알렸던 옛 번호는 전부 지금 무효예요. 알렸던 번호 모두 무효라고 업체에 알렸으면 기록해 주세요.';

  return (
    <div className="border-b bg-red-50/40">
      <RecordAction
        recordKey={revocationRecord(shipmentId)}
        pending={pending}
        title={title}
        label={title}
        actionLabel="무효 알림 기록"
        buildBody={(method) => ({
          kind: 'revocation',
          request: { holderId, shipmentIds: [shipmentId], method },
        })}
        send={async (body, idempotencyKey) => {
          if (body.kind !== 'revocation') throw new Error('다른 기록의 본문');
          const result = await revoke.mutateAsync({
            request: body.request,
            idempotencyKey,
          });
          return result.revoked > 0
            ? `알렸던 옛 번호 ${result.revoked}개가 무효라고 알렸음을 기록했어요.`
            : '다른 담당자가 먼저 무효 알림을 기록했어요.';
        }}
      />
    </div>
  );
}

function WaybillLine({ row }: { row: ConsignmentWaybillRow }) {
  const current = row.number.state === 'current';

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
      <span
        className={cn(
          'font-mono',
          !current && 'text-muted-foreground line-through'
        )}
      >
        {row.trackingNo}
      </span>
      <span className="text-muted-foreground">{row.carrierName}</span>
      <span className="text-muted-foreground">
        {dispatchedText(row.dispatchedAt)} 출고
      </span>
      <span
        className={cn(
          'rounded border px-2 py-0.5 text-xs font-medium',
          current
            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
            : 'border-border bg-muted text-muted-foreground'
        )}
      >
        {numberText(row)}
      </span>
      <span
        className={cn(
          'rounded border px-2 py-0.5 text-xs',
          row.pickup === 'scanned'
            ? 'border-border text-muted-foreground'
            : 'border-amber-200 bg-amber-50 text-amber-800'
        )}
      >
        {pickupText(row)}
      </span>
    </li>
  );
}
