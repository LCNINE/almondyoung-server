'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCan } from '@/hooks/use-permission';
import type {
  ConsignmentWaybillPage,
  ConsignmentWaybillQuery,
  ConsignmentWaybillRow,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  useConsignmentHolders,
  useConsignmentWaybills,
} from '@/lib/services/orders/carrier-tracking';
import { cn } from '@/lib/utils';
import {
  PAGE_SIZE,
  attentionText,
  defaultPeriod,
  dispatchedText,
  groupByShipment,
  handoverCount,
  handoverText,
  holderErrorText,
  mixedText,
  numberText,
  orderNosText,
  periodQuery,
  pickupText,
  rangeText,
  shortId,
  waybillErrorText,
} from '../display';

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
          <p className="text-sm text-muted-foreground">
            {submitted.holderName || '고른 화주'} · {submitted.fromDate} ~{' '}
            {submitted.toDate} 출고
            {submitted.needsCheck && ' · 다시 확인할 상자만'}
          </p>

          {waybills.isError ? (
            <p role="alert" className="text-sm text-red-600">
              {waybillErrorText(waybills.error)}
            </p>
          ) : waybills.isPending ? (
            <p className="text-sm text-muted-foreground">불러오는 중…</p>
          ) : (
            <WaybillResult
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

function WaybillResult({
  page,
  needsCheck,
  refreshing,
  onFirst,
  onPrev,
  onNext,
}: {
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

  async function copyHandover() {
    try {
      await navigator.clipboard.writeText(handoverText(page));
      toast.success(`현재 번호 ${current}건을 복사했어요.`);
    } catch {
      toast.error('복사하지 못했어요. 목록에서 번호를 직접 옮겨 주세요.');
    }
  }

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
            disabled={current === 0 || refreshing}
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
