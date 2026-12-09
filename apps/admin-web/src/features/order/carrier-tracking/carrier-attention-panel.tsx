'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useCan } from '@/hooks/use-permission';
import { CornerDownRight, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { Can, CanOpen } from '@/components/auth/can';
import type {
  CarrierTrackingAttentionItem,
  CarrierTrackingItem,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  useCarrierTrackingAttention,
  useRecheckCarrierTracking,
} from '@/lib/services/orders/carrier-tracking';
import {
  MergedDataTable,
  type MergedTableColumn,
} from '@/components/common/merged-data-table';
import { ChannelCell } from '@/components/common/channel-cell';
import {
  LIST_BUTTON,
  LIST_LINK,
  LIST_MINI,
} from '@/components/common/list-styles';
import { trackingUrlOf } from '@/features/order/history/components/list/row-info-dialogs';
import { carrierLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { cn } from '@/lib/utils/ui';
import { readableOrderNo } from '@/lib/utils/order-no';
import { CarrierConfirmDialog } from './carrier-confirm-dialog';
import { CarrierTrackingActions } from './carrier-tracking-actions';
import {
  ATTENTION_TITLE,
  attentionText,
  confirmationText,
  lastCheckText,
  nextStepText,
  pollingText,
  recheckResult,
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
      {pollingNotice && attention === 0 && (
        <p role="alert" className="break-keep text-xs text-red-600">
          {pollingNotice}
        </p>
      )}
      {attention > 0 && (
        <ItemList
          label="택배사 확인이 필요한 송장"
          items={raised}
          notice={standalone ? (pollingNotice ?? undefined) : undefined}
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

type Row = {
  key: string;
  seq: number;
  item: CarrierTrackingAttentionItem;
};

function orderDateText(iso: string): string {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
}

function openTracking(url: string) {
  window.open(url, 'popup_trace', 'width=800,height=800,scrollbars=yes');
}

function columnsOf({
  now,
  canRecall,
  actorName,
  onConfirm,
}: {
  now: Date;
  canRecall: boolean;
  actorName: ActorName;
  onConfirm: (item: CarrierTrackingItem) => void;
}): MergedTableColumn<Row>[] {
  return [
    {
      key: 'orderDate',
      label: '주문일자',
      width: '84px',
      render: (_, { item }) => (
        <span className="whitespace-nowrap">
          {item.box ? orderDateText(item.box.orderDate) : '-'}
        </span>
      ),
    },
    {
      key: 'channel',
      label: '판매처',
      width: '78px',
      render: (_, { item }) =>
        item.box ? <ChannelCell channel={item.box.salesChannel} /> : '-',
    },
    {
      key: 'orderNo',
      label: '주문번호',
      width: '114px',
      render: (_, { item }) =>
        item.orders.map((order) => (
          <CanOpen
            key={order.salesOrderId}
            screen="/order/history"
            fallback={
              <span className="block" title={order.orderNo}>
                #{readableOrderNo(order.orderNo)}
              </span>
            }
          >
            <Link
              href={`/order/history?orderNo=${encodeURIComponent(order.channelOrderId)}`}
              title={order.orderNo}
              className={cn(LIST_LINK, 'block')}
            >
              #{readableOrderNo(order.orderNo)}
            </Link>
          </CanOpen>
        )),
    },
    {
      key: 'products',
      label: '상품',
      align: 'left',
      render: (_, { item }) =>
        item.box?.products.map((product, i) => (
          <span key={i} className="block">
            {product.name}
            {product.quantity > 1 && ` (${product.quantity}개)`}
            <span className="flex items-center gap-0.5 text-[#008000]">
              <CornerDownRight className="size-3 text-[#025497]" />
              {product.option}
            </span>
          </span>
        )),
    },
    {
      key: 'people',
      label: '주문자 / 수령자',
      width: '112px',
      render: (_, { item }) =>
        item.box ? (
          <>
            {item.box.ordererName || (
              <span className="text-[#aaa]">미입력</span>
            )}
            /{item.box.recipientName || '-'}
          </>
        ) : (
          '-'
        ),
    },
    {
      key: 'tracking',
      label: '배송추적',
      width: '130px',
      render: (_, { item }) => {
        const url = trackingUrlOf(item.carrier, item.trackingNo);

        return (
          <>
            <div>{carrierLabel(item.carrier)}</div>
            <div className="whitespace-nowrap tabular-nums">
              [{item.trackingNo}]
            </div>
            {url && (
              <button
                type="button"
                className={cn(LIST_LINK, 'inline-flex items-center gap-1')}
                onClick={() => openTracking(url)}
              >
                <Truck className="size-4" />
                배송추적
              </button>
            )}
          </>
        );
      },
    },
    {
      key: 'status',
      label: '상태',
      width: '220px',
      align: 'left',
      render: (_, { item }) => (
        <>
          {item.kind && <b className="block">{ATTENTION_TITLE[item.kind]}</b>}
          <span className="block">{attentionText(item, now)}</span>
          {item.kind && (
            <span className="block text-[12px] text-[#777]">
              {nextStepText(item.kind, canRecall)}
            </span>
          )}
          {item.confirmations[0] && (
            <span className="block text-[12px] text-[#777]">
              앞선 확인:{' '}
              {confirmationText(
                item.confirmations[0],
                actorName(item.confirmations[0].actorId)
              )}
            </span>
          )}
          <span className="block text-[12px] text-[#999]">
            {lastCheckText(item, now)}
          </span>
        </>
      ),
    },
    {
      key: '_actions',
      label: '기능',
      width: '106px',
      render: (_, { item }) => (
        <div className="flex flex-col gap-[3px]">
          <CarrierTrackingActions
            item={item}
            onConfirm={onConfirm}
            buttonClassName={LIST_MINI}
          />
          <Link
            href={`/order/fulfillments?shipmentId=${encodeURIComponent(item.shipmentId)}`}
            className={cn(LIST_MINI, 'grid place-items-center')}
          >
            상자 상세
          </Link>
        </div>
      ),
    },
  ];
}

function ItemList({
  label,
  items,
  notice,
  now,
  canRecall,
  actorName,
  onConfirm,
}: {
  label: string;
  items: CarrierTrackingAttentionItem[];
  notice?: string;
  now: Date;
  canRecall: boolean;
  actorName: ActorName;
  onConfirm: (item: CarrierTrackingItem) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const recheck = useRecheckCarrierTracking();
  const ids = items.map((item) => item.dispatchAttemptId);
  const chosen = ids.filter((id) => picked.has(id));
  const rows: Row[] = items.map((item, index) => ({
    key: item.dispatchAttemptId,
    seq: items.length - index,
    item,
  }));

  const recheckPicked = async () => {
    const targets = chosen;
    setRunning(true);
    let failed = 0;

    for (const id of targets) {
      const before = items.find((row) => row.dispatchAttemptId === id);

      try {
        const { items: after } = await recheck.mutateAsync(id);
        const result = before
          ? recheckResult(
              before,
              after.find((row) => row.dispatchAttemptId === id),
              new Date()
            )
          : null;

        if (!result || result.tone === 'error') {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }

    setPicked(
      (current) => new Set([...current].filter((id) => !targets.includes(id)))
    );
    setRunning(false);

    if (failed > 0) {
      toast.error(
        `${targets.length}건 중 ${failed}건을 다시 조회하지 못했습니다.`
      );
    } else {
      toast.success(`${targets.length}건을 다시 조회했습니다.`);
    }
  };

  return (
    <div role="group" aria-label={label} className="pt-1">
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[13px]">
        <div className="flex h-8 border border-[#ccc] leading-[30px]">
          <span className="border-r border-[#ccc] bg-[#eee] px-3">총</span>
          <span className="border-r border-[#ccc] px-3">
            {items.length.toLocaleString()}건
          </span>
          <span className="bg-[#eee] px-3">선택 {chosen.length}건</span>
        </div>
        <Can run={useRecheckCarrierTracking}>
          <button
            type="button"
            disabled={chosen.length === 0 || running}
            onClick={() => void recheckPicked()}
            className={LIST_BUTTON}
          >
            {running ? '조회 중…' : '선택된 항목 다시 조회'}
          </button>
        </Can>
        {notice && (
          <p
            role="alert"
            className="ml-auto break-keep text-right text-xs text-red-600"
          >
            {notice}
          </p>
        )}
      </div>
      <MergedDataTable<Row>
        data={rows}
        columns={columnsOf({ now, canRecall, actorName, onConfirm })}
        rowKey="key"
        groupKey="key"
        selectable
        selectedRowKeys={new Set(chosen)}
        onSelectedRowKeysChange={(keys) => {
          if (!running) {
            setPicked(keys);
          }
        }}
        isRowSelectable={() => !running}
        renderUnderCheckbox={(row) => <div className="mt-0.5">{row.seq}</div>}
        className="p-0"
        getRowClassName={(_, index) => cn(index % 2 === 1 && 'bg-[#ecf5ff]')}
      />
    </div>
  );
}
