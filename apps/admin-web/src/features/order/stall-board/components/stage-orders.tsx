'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useOrderProgressOrders } from '@/lib/services/orders/queries';
import {
  BOARD_STAGES,
  BoardStageKey,
  ProgressItem,
  StageSummary,
  formatDwell,
  gaveUpBadge,
  stateLabel,
} from '@/lib/api/domains/orders/order-progress.shape';
import { settlementLabel, settlementReason, settlementTiming } from '@/lib/api/domains/orders/cancel-request.shape';
import { SettlementActions } from '@/features/order/cancel-settlement/settlement-actions';
import { ManualRefundTodo } from '@/features/order/cancel-settlement/manual-refund-todo';
import { CarrierAttentionPanel } from '@/features/order/carrier-tracking/carrier-attention-panel';
import { PendingTransfers } from './pending-transfers';
import { ShortageCell } from './shortage-cell';
import { ShortageSplitAction } from './shortage-split-action';
import { WalletRefundHoldActions } from './wallet-refund-hold-actions';
import { WalletRefundBulkAction } from './wallet-refund-bulk-action';
import { Can } from '@/components/auth/can';
import { tierBadgeText } from '@/features/order/allocation-tier/allocation-tier-copy';
import {
  AllocationTierDialog,
  type AllocationTierDialogTarget,
} from '@/features/order/allocation-tier/allocation-tier-dialog';
import { AllocationTierMenu } from '@/features/order/allocation-tier/allocation-tier-menu';
import { boardTierMenu } from '@/features/order/allocation-tier/tier-menu-placement';
import { useChangeAllocationTier } from '@/lib/services/orders/mutations';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { BOARD_CHANNELS, type BoardFilters } from '../board-url';
import { boardOrderNo } from '../board-order-no';
import type { CsDrafts, SetCsDraft } from '../cs/cs-drafts';
import { emptyCsDraft } from '../cs/cs-drafts';
import { ContactCell, CustomerCell, GoodsCell } from '../cs/cs-cells';
import { CsDetail } from '../cs/cs-detail';
import { cn } from '@/lib/utils/ui';
import { ChannelCell } from '@/components/common/channel-cell';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import { LIST_BUTTON, LIST_LINK } from '@/components/common/list-styles';
import {
  BODY_CELL,
  HEAD_CELL,
  isRowClickIgnored,
} from '@/components/common/merged-data-table';


function ToolbarSelect(props: {
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <span className="relative inline-flex items-center">
      <select
        className="h-8 appearance-none rounded-[3px] border border-[#bbb] bg-white pl-2.5 pr-7 text-[13px]"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      >
        {props.children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 size-3.5 text-[#666]" />
    </span>
  );
}

const TH = cn(HEAD_CELL, 'first:border-l');
function tierText(tier: ProgressItem['allocationTier']): string | null {
  return tier ? tierBadgeText(tier) : null;
}

const TD = cn(BODY_CELL, 'text-center first:border-l');
// 예약 줄 조치 칸의 두 버튼을 같은 크기로 맞춘다
const RESERVE_ACTION = 'h-7 w-[92px] justify-center px-2 text-xs';
const TD_LEFT = cn(BODY_CELL, 'text-left first:border-l');
// 표가 화면보다 넓어 가로로 밀려도 조치 칸은 오른쪽에 남는다
const ACTION_STICKY = 'sticky right-0 z-10 shadow-[-1px_0_0_#cecece]';
const ACTION_TD = cn(TD, ACTION_STICKY, 'bg-inherit');

/** 아래 목록 — 세부 상태 칩, 갇힘만, 채널, 정렬. 체류 긴 순이 기본(스펙 D7). 주문번호를 누르면 줄 아래에 CS 상세를 편다. */
export function StageOrders(props: {
  stage: Exclude<BoardStageKey, 'collect'>;
  summary: StageSummary | undefined;
  now: Date;
  drafts: CsDrafts;
  setDraft: SetCsDraft;
  hidePanel?: boolean;
  filters: BoardFilters;
  onFilters: (change: Partial<BoardFilters>) => void;
}) {
  const { state, stuck, channel, sort } = props.filters;
  const followUpDue = props.filters.followUp;
  const setState = (next: string) => props.onFilters({ state: next });
  const setStuck = (next: boolean) => props.onFilters({ stuck: next });
  const setFollowUpDue = (next: boolean) =>
    props.onFilters({ followUp: next });
  const setChannel = (next: string) => props.onFilters({ channel: next });
  const setSort = (next: 'dwell' | 'ordered') =>
    props.onFilters({ sort: next });
  // 펼친 줄은 목록이 다시 읽혀 빠져도 닫지 않는다 — 보던 상세를 잃지 않게 마지막 값을 들고 있다
  const [opened, setOpened] = useState<ProgressItem | null>(null);
  const [tiering, setTiering] = useState<AllocationTierDialogTarget | null>(
    null
  );
  const isCancelRequest = props.stage === 'cancel_request';
  const isReserve = props.stage === 'reserve';
  const states = props.summary?.states ?? [];
  const summaryKnown = props.summary !== undefined;
  const activeState =
    !summaryKnown ||
    (states.length >= 2 && states.some((s) => s.state === state))
      ? state
      : '';

  useEffect(() => {
    if (summaryKnown && state !== '' && activeState === '') {
      setState('');
    }
  }, [summaryKnown, state, activeState]);

  const q = useOrderProgressOrders({
    stage: props.stage,
    state: activeState,
    stuck,
    followUpDue,
    channel,
    sort,
  });
  const meta = BOARD_STAGES.find((s) => s.key === props.stage)!;
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const colWidths = [
    130,
    90,
    190,
    0,
    110,
    items.some((r) => gaveUpBadge(r.gaveUp)) ? 190 : 90,
    ...(isReserve ? [200] : []),
    120,
    90,
    ...(isReserve ? [110] : isCancelRequest ? [130] : []),
  ];
  const columns = colWidths.length;
  const tableMinWidth = colWidths.reduce((sum, w) => sum + w, 0) + 220;
  const open = props.summary?.open ?? 0;
  const stuckTotal = props.summary?.stuck ?? 0;
  const walletReviewCount =
    states.find((entry) => entry.state === 'wallet_review_required')?.open ?? 0;
  const authorName = useOperatorNames(
    items.map((r) => r.cs?.lastContact?.authorId)
  );
  const listed = opened
    ? items.find((r) => r.salesOrderId === opened.salesOrderId)
    : undefined;
  const toggle = (r: ProgressItem) => {
    if (opened?.salesOrderId === r.salesOrderId) {
      setOpened(null);
      return;
    }
    setOpened(r);
    props.setDraft(r.salesOrderId, (d) => d);
  };
  const detail = opened && (
    <>
      {props.stage === 'fo' && (
        <WalletRefundHoldActions
          item={listed ?? opened}
          inList={listed !== undefined}
          onRefresh={async () => (await q.refetch()).isSuccess}
        />
      )}
      <CsDetail
        key={opened.salesOrderId}
        stage={props.stage}
        item={listed ?? opened}
        inList={listed !== undefined}
        now={props.now}
        draft={props.drafts[opened.salesOrderId] ?? emptyCsDraft()}
        setDraft={props.setDraft}
        onClose={() => setOpened(null)}
      />
    </>
  );

  return (
    <section className="flex flex-col rounded-lg border bg-white">
      <div className="flex flex-col gap-2.5 border-b px-4 py-2.5">
        {!props.hidePanel && (
          <h2 className="text-base font-semibold">
            {props.stage === 'track'
              ? '발송 후 추적'
              : meta.no
                ? `${meta.no} ${meta.name}`
                : meta.name}
          </h2>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-8 border border-[#ccc] text-[13px] leading-[30px]">
            {states.length >= 2 ? (
              [{ state: '', open, stuck: 0 }, ...states].map((s) => (
                <button
                  key={s.state || '__all'}
                  type="button"
                  aria-pressed={activeState === s.state}
                  onClick={() => setState(s.state)}
                  className={cn(
                    'border-r border-[#ccc] px-3 last:border-r-0 hover:bg-[#f3f3f3]',
                    activeState === s.state && 'bg-[#eee] font-bold'
                  )}
                >
                  {s.state ? stateLabel(s.state) : '전체'}
                  <span className="ml-1 tabular-nums">
                    {s.open.toLocaleString('ko-KR')}
                  </span>
                  {s.stuck > 0 && (
                    <span className="ml-1 font-semibold text-red-600">
                      ⚠{s.stuck.toLocaleString('ko-KR')}
                    </span>
                  )}
                </button>
              ))
            ) : (
              <>
                <span className="border-r border-[#ccc] bg-[#eee] px-3 font-bold">
                  총
                </span>
                <span className="px-3 tabular-nums">
                  {open.toLocaleString('ko-KR')}건
                </span>
                {stuckTotal > 0 && (
                  <span className="border-l border-[#ccc] px-3">
                    갇힘{' '}
                    <span className="font-semibold tabular-nums text-red-600">
                      {stuckTotal.toLocaleString('ko-KR')}
                    </span>
                    건
                  </span>
                )}
              </>
            )}
          </div>
          <label className="flex cursor-pointer items-center gap-1 text-[13px]">
            <input
              type="checkbox"
              checked={stuck}
              onChange={(e) => setStuck(e.target.checked)}
              className="accent-blue-600"
            />
            갇힘만
          </label>
          <label className="flex cursor-pointer items-center gap-1 text-[13px]">
            <input
              type="checkbox"
              checked={followUpDue}
              onChange={(e) => setFollowUpDue(e.target.checked)}
              className="accent-blue-600"
            />
            오늘 연락할 주문
          </label>
          <div className="ml-auto flex items-center gap-2">
            <ToolbarSelect value={channel} onChange={setChannel}>
              <option value="">모든 채널</option>
              {BOARD_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {siteLabel(c)}
                </option>
              ))}
            </ToolbarSelect>
            <ToolbarSelect
              value={sort}
              onChange={(v) => setSort(v === 'ordered' ? 'ordered' : 'dwell')}
            >
              <option value="dwell">체류 긴 순</option>
              <option value="ordered">주문일 최신순</option>
            </ToolbarSelect>
          </div>
        </div>
      </div>
      {props.stage === 'fo' && (
        <WalletRefundBulkAction
          count={walletReviewCount}
          onRefresh={async () => (await q.refetch()).isSuccess}
        />
      )}
      {isCancelRequest && <PendingTransfers now={props.now} />}
      {props.stage === 'track' && !props.hidePanel && (
        <CarrierAttentionPanel now={props.now} />
      )}
      {detail && !listed && <div className="border-b">{detail}</div>}
      {q.isError && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b px-4 py-2 text-sm text-red-600"
        >
          {items.length > 0
            ? '새 목록을 확인하지 못했습니다. 아래는 조금 전 목록입니다.'
            : '목록을 불러오지 못했습니다.'}
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={() => void q.refetch()}
          >
            다시 시도
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <div className="px-4 py-10 text-center text-muted-foreground">
          {q.isLoading || q.isError
            ? ''
            : open
              ? '조건에 맞는 주문 없음'
              : '이 단계에 머무는 주문 없음'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table
            style={{ minWidth: tableMinWidth }}
            className="w-full table-fixed border-separate border-spacing-0 text-[13px] leading-[1.45] tracking-[-0.02em] text-[#333]"
          >
            <colgroup>
              {colWidths.map((width, i) => (
                <col key={i} style={width ? { width } : undefined} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className={TH}>주문번호</th>
                <th className={TH}>판매처</th>
                <th className={TH}>고객 · 연락처</th>
                <th className={TH}>상품 · 금액</th>
                <th className={TH}>주문일</th>
                <th className={TH}>세부 상태</th>
                {isReserve && <th className={TH}>모자람</th>}
                <th className={TH}>연락</th>
                <th className={TH}>체류</th>
                {(isCancelRequest || isReserve) && <th className={cn(TH, ACTION_STICKY)}>조치</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((r, index) => {
                const badge = gaveUpBadge(r.gaveUp);
                const expanded = opened?.salesOrderId === r.salesOrderId;
                // 보류 주문은 일부러 재고를 잡지 않는다 — 모자람·입고 예정·나눠 보내기는 재고 부족처럼 읽힌다
                const held = r.allocationTier === 'hold';
                return (
                  <Fragment key={r.salesOrderId}>
                  <tr
                    className={cn(
                      'cursor-pointer bg-white hover:bg-[#ffeeee]!',
                      index % 2 === 1 && 'bg-[#ecf5ff]'
                    )}
                    onClick={(e) => {
                      if (isRowClickIgnored(e)) return;
                      toggle(r);
                    }}
                  >
                    <td className={TD}>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        title={r.orderNo}
                        className={cn(LIST_LINK, '[overflow-wrap:anywhere]')}
                        onClick={() => toggle(r)}
                      >
                        {expanded ? '▾' : '▸'} {boardOrderNo(r)}
                      </button>
                    </td>
                    <td className={TD}>
                      <ChannelCell channel={r.salesChannel} />
                    </td>
                    <td className={TD}>
                      <CustomerCell
                        customerName={r.customerName}
                        cs={r.cs}
                        expanded={expanded}
                        onOpen={() => toggle(r)}
                      />
                    </td>
                    <td className={TD_LEFT}>
                      <GoodsCell cs={r.cs} />
                    </td>
                    <td className={TD}>
                      {new Date(r.orderedAt).toLocaleDateString('ko-KR', {
                        dateStyle: 'short',
                      })}
                      <br />
                      {new Date(r.orderedAt).toLocaleTimeString('ko-KR', {
                        timeStyle: 'short',
                      })}
                    </td>
                    <td className={TD_LEFT}>
                      <div className="flex flex-col gap-[3px] break-keep text-[12px]">
                        <span>
                          {r.settlement ? settlementLabel(r.settlement) : stateLabel(r.state)}
                        </span>
                        {tierText(r.allocationTier) && (
                          <span className="font-bold text-[#222]">
                            {tierText(r.allocationTier)}
                          </span>
                        )}
                        {badge && (
                          <span className="font-bold text-red-600" title={badge.title}>
                            {badge.text}
                            <span className="mt-[3px] block font-normal text-[#333]">
                              {badge.todo}
                            </span>
                          </span>
                        )}
                      </div>
                      {r.settlement && (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {settlementTiming(r.settlement, props.now.getTime())}
                          {settlementReason(r.settlement) && (
                            <span className="ml-1.5 text-red-600">{settlementReason(r.settlement)}</span>
                          )}
                          <ManualRefundTodo settlement={r.settlement} walletIntentId={r.walletIntentId} />
                        </div>
                      )}
                    </td>
                    {isReserve && (
                      <td className={TD_LEFT}>
                        {held ? (
                          <span className="text-xs text-muted-foreground">
                            배정 보류 — 재고를 잡지 않습니다
                          </span>
                        ) : (
                          r.shortage && (
                            <ShortageCell shortage={r.shortage} now={props.now} />
                          )
                        )}
                      </td>
                    )}
                    <td className={TD_LEFT}>
                      <ContactCell cs={r.cs} now={props.now} authorName={authorName} />
                    </td>
                    <td
                      className={cn(
                        TD,
                        'tabular-nums',
                        r.stuck && 'font-semibold text-red-600'
                      )}
                    >
                      {formatDwell(
                        props.now.getTime() - new Date(r.stageEnteredAt).getTime()
                      )}
                    </td>
                    {isReserve && (
                      <td className={ACTION_TD}>
                        <div className="flex flex-col items-center gap-[3px]">
                          {r.shortage && !held ? <ShortageSplitAction shortage={r.shortage} fulfillmentOrderId={r.fulfillmentOrderId} className={RESERVE_ACTION} /> : null}
                          <TierMenu item={r} stage={props.stage} onPick={setTiering} />
                        </div>
                      </td>
                    )}
                    {isCancelRequest && (
                      <td className={cn(ACTION_TD, 'whitespace-nowrap')}>
                        {r.settlement ? (
                          <SettlementActions
                            className="flex-col items-stretch"
                            salesOrderId={r.salesOrderId}
                            settlement={r.settlement}
                            walletIntentId={r.walletIntentId}
                          />
                        ) : null}
                      </td>
                    )}
                  </tr>
                  {expanded && (
                    <tr>
                      <td
                        colSpan={columns}
                        className="border-x border-b border-[#cecece] bg-white p-0"
                      >
                        {detail}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && (
        <button
          type="button"
          className="border-t py-2 text-sm text-muted-foreground"
          onClick={() => void q.fetchNextPage()}
        >
          더 보기
        </button>
      )}
      <AllocationTierDialog target={tiering} onClose={() => setTiering(null)} />
    </section>
  );
}

function TierMenu(props: {
  item: ProgressItem;
  stage: BoardStageKey;
  onPick: (target: AllocationTierDialogTarget) => void;
}) {
  const placement = boardTierMenu(props.stage, props.item);
  if (placement.kind !== 'menu') return null;
  return (
    <Can run={useChangeAllocationTier}>
      <AllocationTierMenu
        current={props.item.allocationTier}
        label={`주문 ${props.item.orderNo} 순위 바꾸기`}
        className={RESERVE_ACTION}
        onPick={(tier) =>
          props.onPick({
            fulfillmentOrderId: placement.fulfillmentOrderId,
            orderText: props.item.orderNo,
            tier,
          })
        }
      />
    </Can>
  );
}
