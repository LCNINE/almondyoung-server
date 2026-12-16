import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { isCommandCode } from '../../core/hardware/scan/commandPrefix';
import {
  useHumanKeys,
  useScanEmit,
  useScanner,
} from '../../core/hardware/scan/useScanner';
import { useReceivingReturns } from '../../domains/customer-returns/api';
import type { ReceivingItem } from '../../domains/customer-returns/types';
import { useStationActions } from '../ActionRegistry';
import type { StationAction } from '../actions';
import { useFeedback } from '../feedback/FeedbackProvider';
import { ScanField } from '../outbound/panels';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import { RETURNS_ACTIONS } from './returnsActions';

const STAGE_LABEL: Record<ReceivingItem['stage'], string> = {
  ready: '검수만 남았어요',
  partial: '덜 왔어요',
  awaiting: '아직 안 왔어요',
};

const NO_FILTER = { q: '', barcode: '' };

/**
 * 받을 반품 목록 — 위가 먼저 할 일(검수만 남음 → 덜 옴 → 아직 안 옴, 서버가 정렬한다).
 * F9·숫자 = 검색, 상품 스캔 = 그 상품의 반품(하나면 바로 연다), ↑↓·Enter·클릭 = 연다.
 */
export function ReturnList({
  warehouseId,
  onOpen,
  onActivity,
}: {
  warehouseId: string;
  /** scanned — 스캐너로 찍어 열었으면 그 바코드(검색칸에 친 숫자는 싣지 않는다) */
  onOpen(id: string, scanned?: string, customerMasked?: string): void;
  /** 작업자가 새로 무언가 했다 — 앞 안내를 지운다 */
  onActivity(): void;
}) {
  const { signal } = useFeedback();
  const emit = useScanEmit();
  const [filter, setFilter] = useState(NO_FILTER);
  const [draft, setDraft] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  // 찍은 상품 — 그 조회 결과가 오면 하나일 때 연다. fromScanner 면 열린 소포가 그 한 개를 센다
  const [scanned, setScanned] = useState<{
    code: string;
    fromScanner: boolean;
  } | null>(null);
  // 검색칸에 친(찍힌) 숫자 — 주문번호로 0건이면 상품 바코드로 한 번 더 찾는다(입력칸 포커스 중엔 스캔이 버스로 안 온다)
  const [digits, setDigits] = useState<string | null>(null);
  const query = useReceivingReturns(warehouseId, filter);
  const overall = useReceivingReturns(warehouseId, NO_FILTER);
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const cursor = Math.min(selected, Math.max(items.length - 1, 0));
  const filtered = filter.q !== '' || filter.barcode !== '';

  const apply = (next: typeof NO_FILTER) => {
    onActivity();
    setDraft(null);
    setSelected(0);
    setFilter(next);
  };

  useEffect(() => {
    if (digits === null || filter.q !== digits || query.data === undefined)
      return;
    setDigits(null);
    if (query.data.items.length > 0) return;
    setFilter({ q: '', barcode: digits });
    setScanned({ code: digits, fromScanner: false });
  }, [digits, filter.q, query.data]);

  useEffect(() => {
    if (
      scanned === null ||
      filter.barcode !== scanned.code ||
      query.data === undefined
    )
      return;
    setScanned(null);
    if (query.data.items.length === 1)
      onOpen(
        query.data.items[0].id,
        scanned.fromScanner ? scanned.code : undefined,
        query.data.items[0].customerMasked
      );
    else if (query.data.items.length === 0) signal('error');
  }, [scanned, filter.barcode, query.data, onOpen, signal]);

  const openRow = (item: ReceivingItem, index: number) => {
    // 누른 행이 ↑↓ 선택이 된다 — 열기가 실패해도 Enter 가 같은 행을 연다
    setSelected(index);
    onOpen(item.id, undefined, item.customerMasked);
  };

  const onScan = (code: string) => {
    apply({ q: '', barcode: code });
    setScanned({ code, fromScanner: true });
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback((event: { code: string }) => scanRef.current(event.code), [])
  );

  // 검색칸이 열려 있으면 칸이 키를 받는다(입력칸 포커스 중엔 사람 키가 오지 않는다)
  useHumanKeys(
    draft === null
      ? (key: string) => {
          if (/^\d$/.test(key)) {
            onActivity();
            setDraft(key);
          } else if (key === 'ArrowDown')
            setSelected(Math.min(cursor + 1, Math.max(items.length - 1, 0)));
          else if (key === 'ArrowUp') setSelected(Math.max(cursor - 1, 0));
          else if (key === 'Enter' && items[cursor])
            onOpen(items[cursor].id, undefined, items[cursor].customerMasked);
        }
      : null
  );

  /** 검색칸 Enter — 명령 바코드는 버스로 보내 셸이 받게(스펙 §5.3), 아니면 검색 */
  const submit = (raw: string) => {
    const value = raw.trim();
    if (isCommandCode(value)) {
      setDraft(null);
      emit({ code: value, source: 'hid', at: Date.now() });
      return;
    }
    apply({ q: value, barcode: '' });
    setDigits(/^\d+$/.test(value) ? value : null);
  };

  // Esc: 칸이 열려 있으면 칸만 닫는다(걸린 검색은 남는다), 닫혀 있으면 걸린 검색을 지운다
  const escape: StationAction[] =
    draft !== null
      ? [
          {
            ...RETURNS_ACTIONS.clear,
            label: '검색 닫기',
            enabled: true,
            run: () => setDraft(null),
          },
        ]
      : filtered
        ? [
            {
              ...RETURNS_ACTIONS.clear,
              enabled: true,
              run: () => apply(NO_FILTER),
            },
          ]
        : [];
  const actions: StationAction[] = [
    {
      ...RETURNS_ACTIONS.search,
      enabled: true,
      run: () => setDraft((current) => current ?? filter.q),
    },
    ...escape,
  ];
  useStationActions(actions);

  return (
    <section aria-label="받을 반품 목록" className="h-full min-h-0">
      <h1 className="sr-only">반품</h1>
      <WorkFrame
        scan={
          draft !== null ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit(draft);
              }}
            >
              <input
                type="search"
                aria-label="반품 검색"
                autoFocus
                autoComplete="off"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="w-full rounded-[10px] border border-[#1d4ed8] bg-white px-[15px] py-3 text-base text-[#27272a]"
              />
            </form>
          ) : (
            <ScanField placeholder="상품 바코드를 스캔해 주세요" />
          )
        }
        meta={`반품 · 받을 반품 ${overall.data ? overall.data.total : '-'}건`}
        sentence={
          <div className="flex flex-col gap-2">
            <WorkSentence>반품 상자의 상품을 찍으세요</WorkSentence>
            {filtered && draft === null ? (
              <p className="text-base font-semibold text-[#27272a]">
                {filter.q || filter.barcode}
              </p>
            ) : null}
            {query.isError ? (
              <p
                role="alert"
                className="text-base font-semibold text-[#b91c1c]"
              >
                {errorMessage(query.error)}
              </p>
            ) : null}
          </div>
        }
        list={
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
            {query.data && items.length === 0 ? (
              <p className="p-6 text-base text-[#71717a]">
                {filtered ? '찾는 반품이 없어요' : '받을 반품이 없어요'}
              </p>
            ) : null}
            <ul
              role="listbox"
              aria-label="받을 반품"
              className="min-h-0 flex-1 overflow-auto"
            >
              {items.map((item, index) => (
                <ReturnRow
                  key={item.id}
                  item={item}
                  selected={index === cursor}
                  onOpen={() => openRow(item, index)}
                />
              ))}
            </ul>
            {total > items.length ? (
              <p className="shrink-0 border-t border-[#f0f0f1] px-[22px] py-3 text-sm text-[#71717a]">{`외 ${total - items.length}건은 찍거나 검색하세요`}</p>
            ) : null}
          </div>
        }
        actions={null}
      />
    </section>
  );
}

function ReturnRow({
  item,
  selected,
  onOpen,
}: {
  item: ReceivingItem;
  selected: boolean;
  onOpen(): void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  return (
    <li
      ref={ref}
      role="option"
      aria-selected={selected}
      data-order-no={item.orderNo}
      className="border-b border-[#f0f0f1] last:border-b-0"
    >
      {/* 포커스를 받지 않는다 — 누른 뒤 Enter 가 단추 클릭과 사람 Enter 로 두 번 열지 않게 */}
      <button
        type="button"
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onOpen}
        className={cn(
          'flex w-full items-center gap-4 px-[22px] py-4 text-left text-lg',
          selected && 'rounded-lg border-[3px] border-[#1d4ed8]'
        )}
      >
        <span className="min-w-0 flex-1 truncate font-semibold text-[#18181b]">
          {`${item.customerMasked} 님 · ${item.productSummary}`}
        </span>
        <span
          className={cn(
            'shrink-0 text-base font-semibold',
            item.stage === 'ready' ? 'text-[#1d4ed8]' : 'text-[#52525b]'
          )}
        >
          {STAGE_LABEL[item.stage]}
        </span>
      </button>
    </li>
  );
}
