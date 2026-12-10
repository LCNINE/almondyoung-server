'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useOrderProgressSummary } from '@/lib/services/orders/queries';
import {
  useMismatchSummary,
  useQuarantineSummary,
} from '@/lib/services/channel/queries';
import { useCan } from '@/hooks/use-permission';
import { CanOpen } from '@/components/auth/can';
import { permissionLabel } from '@/lib/auth/permission-labels';
import {
  BOARD_STAGES,
  BoardStageKey,
  cellCount,
  headerStatus,
} from '@/lib/api/domains/orders/order-progress.shape';
import { GroupBand, BandCell } from '../components/group-band';
import { StageOrders } from '../components/stage-orders';
import {
  boardParams,
  boardStateFromParams,
  DEFAULT_BOARD_FILTERS,
  type BoardFilters,
  type BoardState,
} from '../board-url';
import { collectCell, known } from '../collect-cell';
import {
  PENDING_TRANSFER_READ,
  PENDING_TRANSFER_SERVED,
} from '../components/pending-transfers';
import { useReadGate } from '@/features/main/read-gate';
import { useCarrierTrackingAttention } from '@/lib/services/orders/carrier-tracking';
import { usePendingRefunds } from '@/lib/services/wallet/queries';
import { pendingTransfersOf } from '@/lib/api/domains/wallet/refund-execution';
import { emptyCsDraft, type CsDrafts } from '../cs/cs-drafts';
import { cn } from '@/lib/utils/ui';
import { CarrierAttentionPanel } from '@/features/order/carrier-tracking/carrier-attention-panel';

export default function StallBoardTemplate() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [board, setBoard] = useState<BoardState>(() =>
    boardStateFromParams(searchParams)
  );
  const selected = board.stage;
  const trackView = selected === 'track';
  const query = boardParams(board).toString();

  // 이 화면이 쓴 주소는 한 번만 건너뛰고, 그 밖의 주소(뒤로 가기·다른 화면의 링크)는 따른다
  const incoming = searchParams.toString();
  const pending = useRef<string[]>([]);
  const lastWritten = useRef(query);
  const [seenQuery, setSeenQuery] = useState(incoming);
  if (incoming === lastWritten.current && pending.current.length > 0) {
    pending.current = [];
  }
  if (seenQuery !== incoming) {
    setSeenQuery(incoming);
    const mine = pending.current.lastIndexOf(incoming);
    if (mine >= 0) {
      pending.current = pending.current.slice(mine + 1);
    } else if (incoming !== query) {
      pending.current = [];
      setBoard(boardStateFromParams(searchParams));
    }
  }

  useEffect(() => {
    if (lastWritten.current !== query) {
      lastWritten.current = query;
      pending.current = [...pending.current, query];
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    }
  }, [query, pathname, router]);

  const selectStage = (stage: BoardStageKey) =>
    setBoard((all) =>
      all.stage === stage ? all : { ...DEFAULT_BOARD_FILTERS, stage }
    );
  const changeFilters = (change: Partial<BoardFilters>) =>
    setBoard((all) => ({ ...all, ...change }));
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  const [drafts, setDrafts] = useState<CsDrafts>({});
  const summary = useOrderProgressSummary();
  // 수집 칸(격리·채널과 어긋남)은 판매처 조회 권한이다 — 없으면 요청하지 않고 그 칸을 «가림»으로 그린다
  const channelRead = useCan(['channel.account.read']);
  const canReadChannel = channelRead.status === 'ready' && channelRead.allowed;
  const quarantine = useQuarantineSummary({ enabled: canReadChannel });
  const mismatch = useMismatchSummary({ enabled: canReadChannel });
  const collectHidden =
    channelRead.status === 'ready' && !channelRead.allowed
      ? `${permissionLabel('channel.account.read')} 권한이 있어야 보입니다`
      : null;

  // 송금 대기는 정산이 끝난 뒤의 일이라 core 단계 수에 없다 — 취소 요청 칸 아래에 따로 센다(목록과 같은 조회)
  const refundRead = useReadGate(PENDING_TRANSFER_READ);
  const pendingRefunds = usePendingRefunds({
    enabled: refundRead.enabled && PENDING_TRANSFER_SERVED,
  });
  const transferCount = pendingRefunds.data
    ? pendingTransfersOf(pendingRefunds.data.data).length
    : 0;
  // 추적 단계 수는 주문 단위라, 택배사 쪽이 어긋난 송장은 따로 센다(목록과 같은 조회)
  const carrier = useCarrierTrackingAttention();
  const carrierNote = !carrier.data
    ? carrier.isError
      ? '택배사 확인 못 함'
      : ''
    : carrier.data.attention > 0
      ? `택배사 확인 ${carrier.data.attention.toLocaleString('ko-KR')}`
      : '';
  const notes = {
    ...(transferCount > 0 && {
      cancel_request: `송금 대기 ${transferCount.toLocaleString('ko-KR')}`,
    }),
    ...(carrierNote && { track: carrierNote }),
  };

  const [tabChoice, setTabChoice] = useState<'carrier' | 'orders' | null>(null);
  const attentionCount = carrier.data?.attention ?? 0;
  const tab =
    tabChoice ?? (carrier.data && attentionCount === 0 ? 'orders' : 'carrier');
  const stages = summary.data?.stages ?? [];
  const hasSummary = summary.data !== undefined;
  const collect = collectCell(known(quarantine), known(mismatch));
  const cells: BandCell[] = [
    { ...collect.cell, hiddenReason: collectHidden },
    ...BOARD_STAGES.slice(1, 12).map((b) => {
      const s = stages.find((x) => x.stage === b.key);
      return {
        key: b.key,
        open: cellCount(s?.open ?? (hasSummary ? 0 : undefined), hasSummary),
        stuck: s?.stuck ?? 0,
        gaveUp: s?.gaveUp ?? 0,
        oldestAt: s?.oldestEnteredAt ?? null,
      };
    }),
    ...stages
      .filter((s) => !BOARD_STAGES.slice(0, 12).some((b) => b.key === s.stage))
      .map((s) => ({
        key: s.stage as BoardStageKey,
        open: s.open,
        stuck: s.stuck,
        gaveUp: s.gaveUp ?? 0,
        oldestAt: s.oldestEnteredAt,
      })),
  ];
  const evaluatedAt = summary.data?.evaluatedAt ?? null;
  const header = headerStatus(
    { isError: summary.isError, hasData: hasSummary },
    evaluatedAt,
    now
  );
  const stale = header.tone === 'stale';
  const shownStage: BoardStageKey = trackView ? 'track' : selected;

  return (
    <div className="flex flex-col gap-4 p-5">
      {trackView && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>홈 / 주문관리 / STEP 4. 상품발송 단계 /</span>
          <b>발송 확인</b>
        </div>
      )}
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-xl font-bold">
          {trackView ? '4-2 발송 확인' : '정체 보드'}
        </h1>
        <span
          className={cn(
            'text-xs text-muted-foreground',
            stale && 'font-semibold text-red-600'
          )}
        >
          {header.text}
        </span>
      </div>
      {!trackView && (
        <GroupBand
          cells={cells}
          selectedStage={selected}
          onSelectStage={selectStage}
          notes={notes}
        />
      )}
      {trackView && (
        <TrackTabs
          tab={tab}
          onTab={setTabChoice}
          attention={attentionCount}
          open={stages.find((s) => s.stage === 'track')?.open ?? 0}
        />
      )}
      {trackView && (
        <div
          role="tabpanel"
          id="track-panel-carrier"
          aria-labelledby="track-tab-carrier"
          hidden={tab !== 'carrier'}
          className="rounded-lg border bg-white"
        >
          <CarrierAttentionPanel now={now} standalone />
        </div>
      )}
      <div
        role={trackView ? 'tabpanel' : undefined}
        id={trackView ? 'track-panel-orders' : undefined}
        aria-labelledby={trackView ? 'track-tab-orders' : undefined}
        hidden={trackView && tab !== 'orders'}
      >
        {shownStage === 'collect' ? (
          <div className="flex flex-wrap gap-2 rounded-lg border bg-white px-4 py-6 text-sm">
            {collectHidden ? (
              <span className="text-muted-foreground">{collectHidden}</span>
            ) : collect.links.length === 0 ? (
              <span className="text-muted-foreground">없음</span>
            ) : (
              collect.links.map((link) => (
                <CanOpen key={link.href} screen={link.href}>
                  <Link
                    href={link.href}
                    className="rounded-md border px-3 py-2 hover:border-slate-400"
                  >
                    {link.label}
                    {link.count !== null && (
                      <b className="ml-1.5 tabular-nums">
                        {link.count.toLocaleString('ko-KR')}
                      </b>
                    )}
                  </Link>
                </CanOpen>
              ))
            )}
          </div>
        ) : (
          <StageOrders
            key={shownStage}
            stage={shownStage}
            summary={stages.find((s) => s.stage === shownStage)}
            now={now}
            drafts={drafts}
            hidePanel={trackView}
            filters={board}
            onFilters={changeFilters}
            setDraft={(id, change) =>
              setDrafts((all) => ({
                ...all,
                [id]: change(all[id] ?? emptyCsDraft()),
              }))
            }
          />
        )}
      </div>
    </div>
  );
}

const TABS = [
  {
    key: 'carrier',
    label: '택배사 확인 필요',
    hint: '택배사 기록이 어긋난 송장. 처리하면 목록에서 빠집니다.',
  },
  {
    key: 'orders',
    label: '배송 중인 주문',
    hint: '발송했고 아직 배송완료가 아닌 주문 전체.',
  },
] as const;

function TrackTabs({
  tab,
  onTab,
  attention,
  open,
}: {
  tab: 'carrier' | 'orders';
  onTab: (next: 'carrier' | 'orders') => void;
  attention: number;
  open: number;
}) {
  const count = { carrier: attention, orders: open };

  const move = (event: React.KeyboardEvent, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
      return;
    }
    const next = TABS[(index + 1) % TABS.length];
    onTab(next.key);
    document.getElementById(`track-tab-${next.key}`)?.focus();
  };

  return (
    <div role="tablist" aria-label="발송 확인" className="flex border-b">
      {TABS.map((t, index) => (
        <button
          key={t.key}
          id={`track-tab-${t.key}`}
          type="button"
          role="tab"
          title={t.hint}
          aria-controls={`track-panel-${t.key}`}
          aria-selected={tab === t.key}
          tabIndex={tab === t.key ? 0 : -1}
          onClick={() => onTab(t.key)}
          onKeyDown={(event) => move(event, index)}
          className={cn(
            '-mb-px min-h-10 border-b-2 border-transparent px-4 text-sm text-muted-foreground',
            tab === t.key && 'border-primary font-semibold text-foreground'
          )}
        >
          {t.label}{' '}
          <span
            className={cn(
              'tabular-nums',
              t.key === 'carrier' && count.carrier > 0 && 'text-[#dc2626]'
            )}
          >
            {count[t.key].toLocaleString('ko-KR')}
          </span>
        </button>
      ))}
    </div>
  );
}
