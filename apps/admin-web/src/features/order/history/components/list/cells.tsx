'use client';

import { Check, Truck } from 'lucide-react';
import type { WorkTier } from '@/lib/api/domains/orders/order-work-view.client';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils/ui';
import { optionTextOf } from '../../utils/option-text';
import { carrierLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import {
  isSentRow,
  isShipHeldRow,
  progressOf,
  uploadedWaybillsOf,
  rowStateOf,
  splitBlockOf,
  type RowStateTone,
  type WorkRow,
} from '../../utils/work-rows';
import { LIST_LINK, LIST_MINI } from './list-dialog';
import { SellmateWaybillCorrection } from './sellmate-waybill-correction';

const TONE: Record<RowStateTone, string> = {
  ok: 'bg-[#1c84c6]',
  part: 'bg-[#8a6a1f]',
  no: 'bg-[#c0392b]',
  match: 'bg-[#7a7a7a]',
  hold: 'bg-[#595f69]',
  ship: 'bg-[#1ab394]',
  muted: 'bg-[#999]',
};

const STOREFRONT_URL = (process.env.NEXT_PUBLIC_STOREFRONT_URL ?? '').replace(
  /\/+$/,
  ''
);

/** 판매처를 누르면 여는 판매처 사이트 */
export const CHANNEL_SITE: Record<string, string> = {
  medusa: STOREFRONT_URL,
  naver: 'https://sell.smartstore.naver.com/#/home/about',
  coupang: 'https://wing.coupang.com',
};

const CHANNEL_NAME: Record<string, string> = {
  medusa: '자사몰',
  naver: '아몬드영',
  coupang: '쿠팡',
  '3pl': '수기·기타',
};

export function ChannelCell({
  channel,
  vendorName,
}: {
  channel: string;
  vendorName?: string;
}) {
  const site = CHANNEL_SITE[channel];
  const content = (
    <>
      <span
        className={cn(
          'inline-block rounded border border-[#ccc] bg-white px-1.5 py-1 text-[11px] leading-[1.15] font-bold text-[#333]',
          channel === 'naver' && 'border-[#03a94d] bg-[#03a94d] text-white',
          channel === 'coupang' && 'border-[#e0b20c] bg-[#f5c518] text-[#222]'
        )}
      >
        {channel === 'naver' ? (
          'N 스토어'
        ) : channel === 'coupang' ? (
          '쿠팡'
        ) : channel === '3pl' ? (
          '수기'
        ) : (
          <>
            ALMOND
            <br />
            YOUNG
          </>
        )}
      </span>
      <span className="mt-0.5 block text-[#1d4f91]">
        {vendorName ?? CHANNEL_NAME[channel] ?? channel}
      </span>
    </>
  );

  return site ? (
    <a href={site} target="_blank" rel="noreferrer">
      {content}
    </a>
  ) : (
    content
  );
}

function TierTag({ tier }: { tier: WorkTier | null | undefined }) {
  if (tier !== 'priority' && tier !== 'low') {
    return null;
  }

  return (
    <span className="mr-1 inline-block rounded-[2px] border border-[#8aa9c9] px-1 text-[11px] font-bold text-[#245b88]">
      {tier === 'priority' ? '우선할당' : '후순위'}
    </span>
  );
}

export function ProductCell({
  row,
  ready,
  canMatch,
  canCompose,
  onMatch,
  onCompose,
  onHistory,
}: {
  row: WorkRow;
  /** 지금 목록의 재고·상자 정보를 다 받았는가 */
  ready: boolean;
  canMatch: boolean;
  canCompose: boolean;
  onMatch: () => void;
  onCompose: () => void;
  onHistory: () => void;
}) {
  const state = rowStateOf(row);
  const items = row.workLine?.items ?? [];

  return (
    <div className="pl-1.5 text-left">
      <div>
        {state && (
          <span
            className={cn(
              'mr-1 inline-block rounded-[3px] px-[7px] py-px font-bold text-white',
              TONE[state.tone]
            )}
          >
            {state.label}
          </span>
        )}
        <TierTag tier={row.workLine?.allocationTier} />
        <span className="font-bold">{row.productName}</span>
        {canMatch && (
          <button
            type="button"
            className={LIST_LINK}
            disabled={!ready || !row.workLine}
            onClick={onMatch}
          >
            [매칭설정]
          </button>
        )}
      </div>
      <div
        className={cn(
          'mt-1 font-bold text-[#6a58b5]',
          !row.optionName && row.optionState === 'unknown' && 'text-[#c20000]'
        )}
      >
        {row.isMatched && row.optionName && '● '}
        {optionTextOf(row)}
      </div>
      {row.box?.supplierBox && (
        <div className="mt-0.5 text-[#555]">
          직배 · <b>{row.box.supplierName ?? '입점사'}</b>
        </div>
      )}
      {row.workLine && (
        <div className="mt-3 border-t border-[#e7dfe6] pt-[7px]">
          {canCompose && (
            <button
              type="button"
              className={LIST_LINK}
              disabled={!ready}
              onClick={onCompose}
            >
              [재고매칭수정]
            </button>
          )}
          <button type="button" className={LIST_LINK} onClick={onHistory}>
            [내역]
          </button>{' '}
          {row.workLine.compositionSource === 'operator' && (
            <span className="mr-1 inline-block rounded-[2px] border border-[#8aa9c9] px-1 text-[11px] font-bold text-[#245b88]">
              개별 지정
            </span>
          )}
          {items.length === 0 ? (
            <span className={row.isMatched ? 'text-[#777]' : 'text-[#bf2a1e]'}>
              {row.isMatched ? '재고상품 비매칭' : '매칭된 재고 없음'}
            </span>
          ) : (
            items.map((item) => (
              <div key={item.skuId} className="inline">
                [{item.skuName}]{' '}
                <span className="text-[#777]">주문수량 x{item.qtyPerUnit}</span>
                <span className="mx-1 text-[#bbb]">|</span>
                <span className="text-[#8b1a7d]">
                  지정창고재고 : {item.stockQty?.toLocaleString() ?? '-'}
                </span>{' '}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function ActionCell({
  row,
  ready,
  canAdd,
  canSplit,
  onView,
  onAdd,
  onSplit,
  onLog,
}: {
  row: WorkRow;
  ready: boolean;
  canAdd: boolean;
  canSplit: boolean;
  onView: () => void;
  onAdd: () => void;
  onSplit: () => void;
  onLog: () => void;
}) {
  const block = ready ? splitBlockOf(row) : '상자 정보 확인 중';
  const page =
    row.channel === 'medusa' && row.masterId && STOREFRONT_URL
      ? `${STOREFRONT_URL}/kr/products/${row.masterId}`
      : null;

  return (
    <div className="flex flex-col gap-[3px]">
      <button type="button" className={LIST_MINI} onClick={onView}>
        입력확인
      </button>
      {canAdd && (
        <button type="button" className={LIST_MINI} onClick={onAdd}>
          추가주문생성
        </button>
      )}
      {canSplit && !isSentRow(row) && (
        <button
          type="button"
          className={LIST_MINI}
          disabled={block !== null}
          title={block ?? undefined}
          onClick={onSplit}
        >
          주문나누기
        </button>
      )}
      {page && (
        <a
          href={page}
          target="_blank"
          rel="noreferrer"
          className={cn(LIST_MINI, 'grid place-items-center')}
        >
          판매처상품페이지
        </a>
      )}
      <button type="button" className={LIST_MINI} onClick={onLog}>
        작업기록
      </button>
    </div>
  );
}

export function PeopleCell({
  row,
  onTrack,
  onReturn,
}: {
  row: WorkRow;
  onTrack: () => void;
  onReturn: (() => void) | null;
}) {
  const trackingNo = row.box?.waybill?.trackingNo;
  const uploaded = uploadedWaybillsOf(row);

  return (
    <>
      <div>
        {row.customerName || '미입력'} <span className="text-[#aaa]">/</span>{' '}
        <span className="text-[#1d4f91]">{row.receiverName || '-'}</span>
        {row.boxSeq !== null && (
          <>
            {' '}
            <span className="text-[#aaa]">/</span>{' '}
            <span className="text-[#c20000]" title="나누기 된 번호입니다.">
              {row.boxSeq}
            </span>
          </>
        )}
      </div>
      {row.memberId ? (
        <a
          href={`/customer-window/${row.memberId}`}
          target="_blank"
          rel="noreferrer"
          className={LIST_LINK}
          title={row.memberEmail}
        >
          {row.memberLoginId ?? row.memberEmail ?? '회원 상세'}
        </a>
      ) : (
        <div className="text-[#777]">비회원 주문</div>
      )}
      {row.totalAmount != null && (
        <div>합계: {row.totalAmount.toLocaleString()}</div>
      )}
      {trackingNo && <div>[{trackingNo}]</div>}
      {trackingNo && (
        <button
          type="button"
          className={cn(LIST_LINK, 'inline-flex items-center gap-1')}
          onClick={onTrack}
        >
          <Truck className="size-4" />
          배송추적
        </button>
      )}
      {uploaded.map((waybill) => (
        <div key={waybill.trackingNo}>
          <div>[{waybill.trackingNo}]</div>
          {waybill.trackingUrl && (
            <a
              href={waybill.trackingUrl}
              target="popup_trace"
              rel="noreferrer"
              className={cn(LIST_LINK, 'inline-flex items-center gap-1')}
            >
              <Truck className="size-4" />
              배송추적
            </a>
          )}
          {waybill.id && row.work && (
            <SellmateWaybillCorrection
              salesOrderId={row.work.salesOrderId}
              orderNo={row.orderNo}
              waybillId={waybill.id}
              carrier={waybill.carrier}
              trackingNo={waybill.trackingNo}
            />
          )}
        </div>
      ))}
      {onReturn && (
        <button
          type="button"
          className={cn(LIST_LINK, 'inline-flex items-center gap-1')}
          onClick={onReturn}
        >
          <Truck className="size-4 -scale-x-100" />
          반품접수
        </button>
      )}
    </>
  );
}

export function ShippingCell({
  row,
  ready,
  canSplit,
  onSplit,
}: {
  row: WorkRow;
  ready: boolean;
  canSplit: boolean;
  onSplit: () => void;
}) {
  const block = ready ? splitBlockOf(row) : '상자 정보 확인 중';

  return (
    <>
      <div className="text-[#bf2a1e]">
        {row.shippingFee ? `${row.shippingFee.toLocaleString()}원` : '선불'}
      </div>
      {(row.boxRowCount > 1 || row.box?.otherOrders) && (
        <div>{row.box?.otherOrders ? '합포장' : '묶음발송'}</div>
      )}
      {canSplit && (row.boxRowCount > 1 || row.box?.otherOrders) && (
        <button
          type="button"
          className={cn(LIST_LINK, 'mt-1')}
          disabled={block !== null}
          title={block ?? undefined}
          onClick={onSplit}
        >
          <b>÷</b> 나누기
        </button>
      )}
    </>
  );
}

const DIRECT_HOLD_HINT =
  '공급처가 보내는 상자라 발송보류를 걸 수 없어요. 못 보내면 송장입력에서 창고 출고로 되돌려 주세요.';

export function ProgressCell({
  row,
  onInvoice,
  onHold,
}: {
  row: WorkRow;
  onInvoice: (() => void) | null;
  onHold: (() => void) | null;
}) {
  const waybill = row.box?.waybill?.trackingNo
    ? row.box.waybill
    : uploadedWaybillsOf(row)[0];
  const actions = [
    { title: row.isMatched ? '매칭됨' : '매칭 안 됨', onClick: null },
    {
      title: waybill?.trackingNo
        ? `${carrierLabel(waybill.carrier)} ${waybill.trackingNo}`
        : '송장번호 미입력',
      onClick: onInvoice,
    },
    {
      title: isSentRow(row)
        ? '발송처리됨'
        : row.box?.supplierBox
          ? DIRECT_HOLD_HINT
          : isShipHeldRow(row)
            ? '발송보류 중. 누르면 보류 해지'
            : '미발송. 누르면 발송보류',
      onClick: onHold,
    },
  ];

  return (
    <div className="inline-flex flex-col gap-[3px] text-left text-[12px] font-bold">
      {progressOf(row).map(({ label, done }, i) => {
        const { title, onClick } = actions[i];
        const content = (
          <>
            <span
              role="img"
              aria-label={done ? '완료' : '미완료'}
              className="grid size-4 shrink-0 place-items-center border border-[#bbb] bg-white"
            >
              {done && (
                <Check className="size-3.5 text-[#2f7df6]" strokeWidth={3} />
              )}
            </span>
            {label}
          </>
        );

        return onClick ? (
          <button
            key={label}
            type="button"
            title={title}
            className="flex cursor-pointer items-center gap-1.5"
            onClick={onClick}
          >
            {content}
          </button>
        ) : title === DIRECT_HOLD_HINT ? (
          <Tooltip key={label}>
            <TooltipTrigger asChild>
              <span className="flex cursor-help items-center gap-1.5">
                {content}
              </span>
            </TooltipTrigger>
            <TooltipContent
              side="bottom"
              align="start"
              sideOffset={4}
              hideArrow
              className="max-w-[300px] animate-none rounded-none border border-[#999] bg-[#f7f7f7] px-1.5 py-0.5 text-[12px] text-[#222] shadow-sm"
            >
              {title}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span key={label} title={title} className="flex items-center gap-1.5">
            {content}
          </span>
        );
      })}
    </div>
  );
}
