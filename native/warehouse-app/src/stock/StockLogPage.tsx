import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWarehouse } from '../app/warehouse-context';
import { Pager } from '../core/design/Pager';
import { Select, type SelectOption } from '../core/design/Select';
import { STOCK_ADJUST_PERMISSION_MESSAGE } from '../core/data/errorMessage';
import { ConflictError } from '../core/data/httpClient';
import { invalidateInventory } from '../core/data/invalidateInventory';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import {
  CancelReceiptDialog,
  type CancelReceiptTarget,
} from '../domains/inbound/CancelReceiptDialog';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import {
  eventReason,
  STOCK_EVENTS_LIMIT,
  StockError,
  stockErrorText,
  useCancelStockEvent,
  useStockEvents,
} from './api';
import { runEach, targetName, type BatchResult } from './batch';
import { BatchResultDialog } from './BatchResultDialog';
import { SkeletonTableRows } from './Skeleton';
import { StockLayout } from './StockLayout';
import { StockWindow } from './StockWindow';
import type { StockEventRow, StockEventsQuery, StockEventType } from './types';

const COLS = [
  '일자',
  '구분',
  '상품명',
  '옵션명',
  '창고명',
  '입력구분',
  '작업구분',
  '수량',
  '작업자',
  '메모',
];

const MAX_RANGE_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

type TypeChoice = 'all' | StockEventType;

type Terms = Omit<StockEventsQuery, 'warehouseId'>;

const TYPE_NAMES: Record<StockEventType, string> = {
  in: '입고',
  out: '출고',
  adjust: '조정',
  move: '이동',
};

const TYPE_OPTIONS: Array<SelectOption<TypeChoice>> = [
  { value: 'all', name: '전체' },
  { value: 'in', name: TYPE_NAMES.in },
  { value: 'out', name: TYPE_NAMES.out },
  { value: 'adjust', name: TYPE_NAMES.adjust },
  { value: 'move', name: TYPE_NAMES.move },
];

const kstToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(
    new Date()
  );

const TIME_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function occurredText(iso: string): string {
  const parts = TIME_PARTS.formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';

  return `${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

function rangeError(from: string, to: string): string {
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

  if (Number.isNaN(days)) {
    return '기간을 넣어 주세요';
  }

  if (days < 0) {
    return '시작일이 종료일보다 늦어요';
  }

  if (days >= MAX_RANGE_DAYS) {
    return `기간은 ${MAX_RANGE_DAYS}일까지 볼 수 있어요`;
  }

  return '';
}

const rowName = (row: StockEventRow) =>
  targetName({
    group: { groupName: row.groupName ?? row.skuName },
    sku: { skuName: row.skuName },
  });

function cancelReason(err: unknown): string {
  if (
    err instanceof ConflictError &&
    err.code === 'STOCK_EVENT_ALREADY_REVERSED'
  ) {
    return '이미 취소된 기록이에요';
  }

  if (err instanceof ConflictError && err.code === 'CONFLICT') {
    return err.message;
  }

  return stockErrorText(err);
}

const OWN_CANCEL: Array<[string, string]> = [
  ['MOVE', 'putaway_internal_move'],
  ['ADJUST_DOWN', 'RETURN'],
];

/** 적치와 회송은 입고 화면에서만 취소한다 */
const hasOwnCancel = (row: StockEventRow) =>
  OWN_CANCEL.some(
    ([type, reason]) => row.transitionType === type && row.reason === reason
  );

const rowState = (row: StockEventRow) => {
  if (row.cancelled) {
    return '취소됨';
  }

  if (row.isReversal) {
    return '취소 기록';
  }

  return '';
};

function adjustNotice(checking: boolean, stockAdjust?: boolean): string {
  if (checking) {
    return '재고 조정 권한을 확인하고 있어요.';
  }

  return stockAdjust === false
    ? STOCK_ADJUST_PERMISSION_MESSAGE
    : '재고 조정 권한을 확인하지 못했어요. 연결을 확인하고 다시 들어와 주세요.';
}

type LastEditId = StockEventRow['lastEditId'];

export function StockLogPage() {
  const qc = useQueryClient();
  const { warehouseId, warehouseName } = useWarehouse();
  const [today] = useState(kstToday);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [type, setType] = useState<TypeChoice>('all');
  const [search, setSearch] = useState('');
  const [formError, setFormError] = useState('');
  const [terms, setTerms] = useState<Terms>({
    from: today,
    to: today,
    page: 1,
  });
  // 고른 때의 수정 번호를 함께 둔다. 목록이 다시 읽혀도 본 값으로 보낸다
  const [picked, setPicked] = useState<Map<string, LastEditId>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [receipt, setReceipt] = useState<CancelReceiptTarget | null>(null);
  const [receiptError, setReceiptError] = useState('');
  const { toast, show } = useSaveToast();
  const query: StockEventsQuery | null = warehouseId
    ? { warehouseId, ...terms }
    : null;
  const events = useStockEvents(query);
  const cancelEvent = useCancelStockEvent();
  const { data: permissions, isPending: checking } = useWorkPermissions();
  const canCancelReceipt = permissions?.inboundShipmentOperate === true;
  const canAdjust = permissions?.stockAdjust === true;
  const rows = events.data?.data ?? [];
  const total = events.data?.total ?? 0;
  const last = Math.max(1, Math.ceil(total / STOCK_EVENTS_LIMIT));
  const loading = events.isFetching || events.isPlaceholderData;

  if (!loading && total > 0 && terms.page > last) {
    setTerms({ ...terms, page: last });
  }

  const targets =
    loading || !canAdjust ? [] : rows.filter((row) => picked.has(row.id));

  const runSearch = () => {
    if (cancelling) {
      return;
    }

    const error = rangeError(from, to);

    setFormError(error);
    setReceiptError('');

    if (error) {
      return;
    }

    const next: Terms = {
      from,
      to,
      ...(type === 'all' ? {} : { type }),
      ...(search.trim() ? { search: search.trim() } : {}),
      page: 1,
    };

    setPicked(new Map());

    if (JSON.stringify(next) === JSON.stringify(terms)) {
      if (query) {
        void events.refetch();
      }

      return;
    }

    setTerms(next);
  };

  const goPage = (page: number) => {
    if (cancelling) {
      return;
    }

    setPicked(new Map());
    setTerms({ ...terms, page });
  };

  const toggle = (row: StockEventRow, on: boolean) =>
    setPicked((now) => {
      const next = new Map(now);

      if (on) {
        next.set(row.id, row.lastEditId);
      } else {
        next.delete(row.id);
      }

      return next;
    });

  const reload = () => {
    invalidateInventory(qc);

    return qc.invalidateQueries({ queryKey: ['stock-groups'] });
  };

  const cancelPicked = async () => {
    setCancelling(true);

    try {
      const done = await runEach(targets, rowName, async (row) => {
        try {
          await cancelEvent.mutateAsync({
            eventId: row.id,
            lastEditId: picked.get(row.id),
          });
        } catch (err) {
          throw new StockError(cancelReason(err));
        }

        return 'done';
      });

      setConfirming(false);
      setPicked(new Map());
      await reload();
      setResult(done);
    } finally {
      setCancelling(false);
    }
  };

  const closeConfirm = () => {
    if (cancelling) {
      return;
    }

    setConfirming(false);
  };

  return (
    <StockLayout
      page="log"
      locked={cancelling}
      overlay={
        receipt &&
        warehouseId && (
          <CancelReceiptDialog
            target={receipt}
            warehouseId={warehouseId}
            onClose={() => setReceipt(null)}
            onFinished={(outcome) => {
              setReceipt(null);

              if (outcome.ok) {
                show({ kind: 'cancelled', detail: outcome.detail });
              } else {
                setReceiptError(outcome.notice);
              }

              void reload();
            }}
          />
        )
      }
      onWarehouse={() => {
        setPicked(new Map());
        setTerms((now) => ({ ...now, page: 1 }));
      }}
    >
      <div className="shead">
        <h2>
          <i aria-hidden="true" />
          검색
        </h2>
      </div>
      <section className="card sbox">
        <div className="frow">
          <div className="fl">기간</div>
          <div className="fc">
            <input
              type="date"
              className="field"
              aria-label="기간 시작"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <span className="lbl">~</span>
            <input
              type="date"
              className="field"
              aria-label="기간 끝"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        <div className="frow">
          <div className="fl">구분</div>
          <div className="fc">
            <Select<TypeChoice>
              label="구분"
              value={type}
              options={TYPE_OPTIONS}
              onChange={setType}
            />
            <input
              className="field"
              style={{ width: 380 }}
              aria-label="상품명"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  runSearch();
                }
              }}
            />
            <button
              type="button"
              className="btn dark"
              disabled={cancelling}
              onClick={runSearch}
            >
              검색
            </button>
          </div>
        </div>
        {formError && (
          <div className="errline" role="alert">
            {formError}
          </div>
        )}
      </section>
      <div className="lhead">
        <b>입출고 목록</b>
        <span style={{ flex: 1 }} />
        {!canAdjust && (
          <span className="lbl">
            {adjustNotice(checking, permissions?.stockAdjust)}
          </span>
        )}
        <button
          type="button"
          className="btn"
          disabled={!targets.length || cancelling}
          onClick={() => setConfirming(true)}
        >
          선택 취소
        </button>
      </div>
      {receiptError && (
        <div className="errline" role="alert">
          {receiptError}
        </div>
      )}
      <section className="card slist">
        <table
          className="logtable"
          aria-label="입출고 목록"
          aria-busy={events.isLoading}
        >
          <thead>
            <tr>
              <th scope="col" aria-label="선택" />
              {COLS.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
              <th scope="col" aria-label="입고 취소" />
            </tr>
          </thead>
          <tbody>
            {events.isLoading && <SkeletonTableRows cols={COLS.length + 2} />}
            {rows.map((row) => {
              const state = rowState(row);
              const isOwn = hasOwnCancel(row);
              const { lineId } = row;
              const reason =
                isOwn && !state
                  ? '입고 화면에서 취소하는 기록이에요'
                  : (eventReason(row) ?? '');
              const why = state && reason === state ? '' : reason;

              return (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${rowName(row)} 선택`}
                      disabled={
                        !canAdjust ||
                        state !== '' ||
                        isOwn ||
                        !!lineId ||
                        cancelling ||
                        loading
                      }
                      checked={picked.has(row.id)}
                      onChange={(e) => toggle(row, e.target.checked)}
                    />
                  </td>
                  <td>{occurredText(row.occurredAt)}</td>
                  <td>{TYPE_NAMES[row.type]}</td>
                  <td className="wrap">{row.groupName ?? row.skuName}</td>
                  <td className="wrap">{row.skuName}</td>
                  <td>{warehouseName ?? '-'}</td>
                  <td>-</td>
                  <td>-</td>
                  <td>{row.quantity}</td>
                  <td>-</td>
                  <td className="wrap">
                    {state && <b>{state}</b>}
                    {state && why ? ' · ' : ''}
                    {why}
                  </td>
                  <td className="act">
                    {lineId && !state && canCancelReceipt && (
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`${rowName(row)} 입고 취소`}
                        disabled={cancelling || loading}
                        onClick={() => {
                          setReceiptError('');
                          setReceipt({
                            lineId,
                            source: row.source ?? undefined,
                            groupName: row.groupName,
                            skuName: row.skuName,
                          });
                        }}
                      >
                        취소
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {events.isError && (
          <div className="errline" role="alert">
            {stockErrorText(events.error)}
          </div>
        )}
        {events.isSuccess && !rows.length && (
          <div className="empty" style={{ padding: '80px 0' }}>
            조건에 맞는 기록이 없어요
          </div>
        )}
      </section>
      <Pager
        current={terms.page}
        last={last}
        onPage={goPage}
        disabled={cancelling}
      />
      {confirming && (
        <StockWindow
          title="선택 취소"
          size="w1"
          onClose={closeConfirm}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                disabled={cancelling}
                onClick={() => void cancelPicked()}
              >
                취소하기
              </button>
              <button
                type="button"
                className="btn"
                autoFocus
                disabled={cancelling}
                onClick={closeConfirm}
              >
                닫기
              </button>
            </>
          }
        >
          <div className="wtext">
            {`${targets.length}건을 취소할까요? 반대 기록이 남아요`}
          </div>
        </StockWindow>
      )}
      <SaveToast toast={toast} />
      {result && (
        <BatchResultDialog
          title="선택 취소"
          doneText={`${result.done}건 취소했어요`}
          result={result}
          onClose={() => setResult(null)}
        />
      )}
    </StockLayout>
  );
}
