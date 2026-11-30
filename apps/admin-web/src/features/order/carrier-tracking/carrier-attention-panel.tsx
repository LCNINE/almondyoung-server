'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CanOpen } from '@/components/auth/can';
import { useCan } from '@/hooks/use-permission';
import type { CarrierTrackingItem } from '@/lib/api/domains/orders/carrier-tracking.client';
import { useCarrierTrackingAttention } from '@/lib/services/orders/carrier-tracking';
import { carrierLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { cn } from '@/lib/utils/ui';
import { readableOrderNo } from '@/lib/utils/order-no';
import { CarrierConfirmDialog } from './carrier-confirm-dialog';
import { CarrierTrackingActions } from './carrier-tracking-actions';
import {
  ATTENTION_TITLE,
  attentionText,
  groupByKind,
  confirmationText,
  lastCheckText,
  nextStepText,
  pollingText,
} from './carrier-tracking-copy';

type ActorName = (id: string | null | undefined) => string;

/** 정체 보드 추적 — 우리는 출고했는데 택배사 쪽이 어긋난 송장 */
export function CarrierAttentionPanel({
  now,
  standalone = false,
}: {
  now: Date;
  standalone?: boolean;
}) {
  const q = useCarrierTrackingAttention();
  const items = q.data?.items ?? [];
  const actorName = useOperatorNames(
    items.flatMap((item) => item.confirmations.map((row) => row.actorId))
  );
  // 적는 사이 목록에서 빠지거나 자리가 바뀌어도 창은 남는다
  const [confirming, setConfirming] = useState<CarrierTrackingItem | null>(
    null
  );

  return (
    <>
      <AttentionBody
        q={q}
        now={now}
        actorName={actorName}
        onConfirm={setConfirming}
        standalone={standalone}
      />
      {confirming && (
        <CarrierConfirmDialog
          opened={confirming}
          latest={items.find(
            (item) => item.dispatchAttemptId === confirming.dispatchAttemptId
          )}
          now={now}
          actorName={actorName}
          onClose={() => setConfirming(null)}
        />
      )}
    </>
  );
}

function AttentionBody({
  q,
  now,
  actorName,
  onConfirm,
  standalone,
}: {
  q: ReturnType<typeof useCarrierTrackingAttention>;
  now: Date;
  actorName: ActorName;
  onConfirm: (item: CarrierTrackingItem) => void;
  standalone: boolean;
}) {
  const recall = useCan(['fulfillment.dispatch.recall']);
  const canRecall = recall.status === 'ready' && recall.allowed;

  if (q.isPending) {
    return (
      <p className="border-b px-4 py-2.5 text-xs text-muted-foreground">
        택배사 확인 필요 송장을 찾는 중입니다.
      </p>
    );
  }
  if (!q.data) {
    return (
      <p className="border-b px-4 py-2.5 text-xs text-red-600">
        택배사 확인 필요 송장을 불러오지 못했습니다.{' '}
        <button
          type="button"
          className="font-medium underline"
          onClick={() => void q.refetch()}
        >
          다시 확인
        </button>
      </p>
    );
  }
  const { attention, waiting, items, polling } = q.data;
  const pollingNotice = pollingText(polling, now);
  if (
    attention === 0 &&
    waiting === 0 &&
    !pollingNotice &&
    !q.isError &&
    !standalone
  ) {
    return null;
  }
  const raised = items.filter((item) => item.raised);
  const parked = items.filter((item) => !item.raised);
  const hidden = attention + waiting - items.length;

  return (
    <div className="space-y-3 border-b bg-white px-4 py-3">
      {q.isError && (
        <p role="alert" className="text-xs font-medium text-red-600">
          다시 불러오지 못해 조금 전 내용을 표시합니다.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void q.refetch()}
          >
            다시 확인
          </button>
        </p>
      )}
      {attention === 0 && standalone && (
        <p className="text-sm text-muted-foreground">
          택배사에 확인할 송장이 없습니다.
        </p>
      )}
      {attention > 0 && !standalone && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">
            택배사 확인 필요{' '}
            <span className="text-[#dc2626]">
              {attention.toLocaleString('ko-KR')}건
            </span>
          </h3>
          {pollingNotice && (
            <p role="alert" className="break-keep text-xs text-red-600">
              {pollingNotice}
            </p>
          )}
        </div>
      )}
      {pollingNotice && (standalone || attention === 0) && (
        <p role="alert" className="break-keep text-xs text-red-600">
          {pollingNotice}
        </p>
      )}
      {attention > 0 && (
        <ItemList
          label="택배사 확인이 필요한 송장"
          items={raised}
          now={now}
          canRecall={canRecall}
          actorName={actorName}
          onConfirm={onConfirm}
        />
      )}
      {waiting > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            확인 후 대기 중 {waiting.toLocaleString('ko-KR')}건
          </summary>
          <ItemList
            label="확인하고 기다리는 송장"
            items={parked}
            now={now}
            canRecall={canRecall}
            actorName={actorName}
            onConfirm={onConfirm}
          />
        </details>
      )}
      {hidden > 0 && (
        <p className="text-xs text-muted-foreground">
          그 밖에 {hidden.toLocaleString('ko-KR')}건이 더 있습니다. 위에서부터
          처리하면 이어서 표시됩니다.
        </p>
      )}
    </div>
  );
}

const COLUMNS = ['송장번호', '주문번호', '상태', '마지막 확인', '기능'];

const CELL =
  'border-r border-[#e6e8ec] px-2.5 py-2 align-middle last:border-r-0 max-md:border-r-0 max-md:p-0';
const LABELED =
  'max-md:flex max-md:justify-between max-md:gap-3 max-md:text-right max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:before:content-[attr(data-l)]';
const LINK =
  'inline-flex items-center whitespace-nowrap text-primary underline underline-offset-2 max-md:min-h-10';

function ItemList({
  label,
  items,
  now,
  canRecall,
  actorName,
  onConfirm,
}: {
  label: string;
  items: CarrierTrackingItem[];
  now: Date;
  canRecall: boolean;
  actorName: ActorName;
  onConfirm: (item: CarrierTrackingItem) => void;
}) {
  return (
    <div role="group" aria-label={label} className="space-y-4 pt-1">
      {groupByKind(items).map((group) => (
        <section key={group.kind} className="space-y-1.5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h4 className="text-[13px] font-bold">
              {ATTENTION_TITLE[group.kind]} {group.items.length}건
            </h4>
            <p className="break-keep text-xs text-muted-foreground">
              {nextStepText(group.kind, canRecall)}
            </p>
          </div>
          <table
            aria-label={ATTENTION_TITLE[group.kind]}
            className="w-full border-collapse border-t-2 border-t-primary text-[13px] max-md:block"
          >
            <thead className="max-md:sr-only">
              <tr className="border-b">
                {COLUMNS.map((column) => (
                  <th
                    key={column}
                    className="h-9 border-r border-[#dfe2e7] bg-[#f5f6f8] px-2 text-center font-semibold whitespace-nowrap last:border-r-0"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="max-md:block">
              {group.items.map((item) => (
                <tr
                  key={item.dispatchAttemptId}
                  className="border-b hover:bg-muted/50 max-md:grid max-md:gap-1.5 max-md:px-3.5 max-md:py-3"
                >
                  <td data-l="송장번호" className={cn(CELL, LABELED)}>
                    <span className="block max-w-[180px] max-md:max-w-none">
                      <span className="block text-[11px] text-muted-foreground">
                        {carrierLabel(item.carrier)}
                      </span>
                      <span
                        title={item.trackingNo}
                        className="block truncate font-semibold tabular-nums"
                      >
                        {item.trackingNo}
                      </span>
                    </span>
                  </td>
                  <td data-l="주문번호" className={cn(CELL, LABELED)}>
                    <span className="flex flex-col items-start max-md:items-end">
                      {item.orders.map((order) => (
                        <CanOpen
                          key={order.salesOrderId}
                          screen="/order/history"
                          fallback={
                            <span title={order.orderNo}>
                              #{readableOrderNo(order.orderNo)}
                            </span>
                          }
                        >
                          <Link
                            href={`/order/history?orderNo=${encodeURIComponent(order.channelOrderId)}`}
                            title={order.orderNo}
                            className={LINK}
                          >
                            #{readableOrderNo(order.orderNo)}
                          </Link>
                        </CanOpen>
                      ))}
                    </span>
                  </td>
                  <td data-l="상태" className={cn(CELL, LABELED)}>
                    <span className="block break-keep max-md:text-right">
                      <span className="block">{attentionText(item, now)}</span>
                      {item.confirmations[0] && (
                        <span className="mt-0.5 block break-words text-xs text-muted-foreground">
                          앞선 확인:{' '}
                          {confirmationText(
                            item.confirmations[0],
                            actorName(item.confirmations[0].actorId)
                          )}
                        </span>
                      )}
                    </span>
                  </td>
                  <td
                    data-l="마지막 확인"
                    className={cn(CELL, LABELED, 'break-keep text-xs')}
                  >
                    {lastCheckText(item, now)}
                  </td>
                  <td data-l="기능" className={cn(CELL, LABELED)}>
                    <span className="flex flex-wrap items-center justify-center gap-1.5 max-md:justify-end">
                      <CarrierTrackingActions
                        item={item}
                        onConfirm={onConfirm}
                      />
                      <Link
                        href={`/order/fulfillments?shipmentId=${encodeURIComponent(item.shipmentId)}`}
                        className="inline-flex h-8 items-center whitespace-nowrap rounded-md border bg-background px-3 text-xs font-medium hover:bg-accent"
                      >
                        상자 상세
                      </Link>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
