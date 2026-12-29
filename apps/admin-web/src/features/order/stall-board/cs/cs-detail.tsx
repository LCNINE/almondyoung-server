'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CanOpen } from '@/components/auth/can';
import {
  CS_FORM_TABLE,
  CS_LIST_TABLE,
  CS_TEXTAREA,
  CS_TITLE,
  LIST_LINK,
  LIST_SMALL,
} from '@/components/common/list-styles';
import { OrderFulfillmentSection } from '@/features/cs/order-lookup/order-fulfillment-section';
import { useReadGate } from '@/features/main/read-gate';
import {
  carrierLabel,
  shipmentStatusLabel,
} from '@/features/order/fulfillments/detail/fulfillment-labels';
import { fulfillmentDetailHref } from '@/features/order/fulfillments/template/detail-href';
import { kstToday } from '@/features/order/matching/lib/date-key';
import {
  BoardStageKey,
  ProgressItem,
  stateLabel,
} from '@/lib/api/domains/orders/order-progress.shape';
import {
  contactPeople,
  type CsContext,
} from '@/lib/api/domains/orders/order-cs.shape';
import { shipmentPhaseLabel } from '@/lib/api/domains/orders/shipment-phase.shape';
import { useMe } from '@/lib/services/auth/queries';
import {
  useCsSalesOrder,
  useOrderCsContext,
} from '@/lib/services/orders/order-cs';
import type { SalesOrderDto } from '@/lib/types/dto/orders';
import { ShortageCell } from '../components/shortage-cell';
import { ShortageSplitAction } from '../components/shortage-split-action';
import { ContactLog, ContactRecords, RetryLine } from './contact-log';
import { CopyText, copyToClipboard } from './copy-text';
import {
  withContact,
  withMemo,
  type CsDraft,
  type SetCsDraft,
} from './cs-drafts';
import { customerNotice } from './customer-notice';
import { MemoEditor } from './memo-editor';
import { boardOrderNo } from '../board-order-no';
import { cn } from '@/lib/utils/ui';

const won = (v: number | null | undefined) =>
  typeof v === 'number' ? `${v.toLocaleString('ko-KR')}원` : '-';

type Address = {
  recipient: string | null;
  phone: string | null;
  address: string | null;
  note: string | null;
};

function addressOf(value: unknown): Address {
  let source: unknown = value;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return {
        recipient: null,
        phone: null,
        address: source as string,
        note: null,
      };
    }
  }
  const o = (
    typeof source === 'object' && source !== null ? source : {}
  ) as Record<string, unknown>;
  const s = (key: string) =>
    typeof o[key] === 'string' && o[key] ? (o[key] as string) : null;
  return {
    recipient: s('recipientName') ?? s('recipient'),
    phone: s('phone'),
    address:
      [
        s('postalCode') && `(${s('postalCode')})`,
        s('roadAddress') ?? s('address'),
        s('detailAddress'),
      ]
        .filter(Boolean)
        .join(' ') || null,
    note: s('deliveryNote'),
  };
}

const MUTED = 'text-[12px] text-[#666]';

const copyable = (value: string | null | undefined, what: string) =>
  value ? (
    <CopyText
      value={value}
      what={what}
      className="whitespace-normal text-left"
    />
  ) : (
    '없음'
  );

function CustomerInfo({ order }: { order: SalesOrderDto }) {
  const addr = addressOf(order.shippingAddress);

  return (
    <table className={CS_FORM_TABLE}>
      <tbody>
        <tr>
          <th scope="row">주문자</th>
          <td>
            {order.customerName ?? '없음'} ·{' '}
            {copyable(order.customerPhone, '주문자 연락처')}
          </td>
        </tr>
        <tr>
          <th scope="row">이메일</th>
          <td>{copyable(order.customerEmail, '이메일')}</td>
        </tr>
        <tr>
          <th scope="row">받는 분</th>
          <td>
            {addr.recipient ?? '없음'} ·{' '}
            {copyable(addr.phone, '받는 분 연락처')}
          </td>
        </tr>
        <tr>
          <th scope="row">배송지</th>
          <td className="break-words">{copyable(addr.address, '배송지')}</td>
        </tr>
        <tr>
          <th scope="row">배송 요청</th>
          <td className="break-words">{addr.note ?? '없음'}</td>
        </tr>
        <tr>
          <th scope="row">결제</th>
          <td className="tabular-nums">
            {won(order.totalAmount)} (배송비 {won(order.shippingFee)})
          </td>
        </tr>
      </tbody>
    </table>
  );
}

function Goods({ order }: { order: SalesOrderDto }) {
  return (
    <section aria-label="주문 상품" className="flex flex-col gap-1.5">
      <h3 className={CS_TITLE}>
        주문 상품 {order.lines.length.toLocaleString('ko-KR')}종
      </h3>
      <div className="max-h-60 overflow-y-auto">
        <table className={CS_LIST_TABLE}>
          <thead>
            <tr>
              <th>상품</th>
              <th className="w-[60px]">수량</th>
              <th className="w-[100px]">금액</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line, i) => (
              <tr key={i}>
                <td className="break-keep [overflow-wrap:anywhere]">
                  {line.productName ?? line.variantId}
                </td>
                <td className="text-center tabular-nums">
                  {line.quantity.toLocaleString('ko-KR')}
                </td>
                <td className="text-right tabular-nums">
                  {won(line.totalPrice)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Boxes({ boxes }: { boxes: CsContext['boxes'] }) {
  const tracked = boxes.filter((b) => b.trackingNo);
  if (tracked.length === 0) return null;

  return (
    <section aria-label="송장" className="flex flex-col gap-1.5">
      <h3 className={CS_TITLE}>송장</h3>
      <table className={CS_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">송장</th>
            <td>
              <ul className="space-y-0.5">
                {tracked.map((b) => (
                  <li key={b.shipmentId} className="flex flex-wrap gap-x-2">
                    <span>{b.carrier ? carrierLabel(b.carrier) : ''}</span>
                    <CopyText value={b.trackingNo ?? ''} what="송장번호" />
                    <Link
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LIST_LINK}
                      href={fulfillmentDetailHref(
                        b.fulfillmentOrderId,
                        b.shipmentId
                      )}
                    >
                      {shipmentStatusLabel(b.status)} — 상자 보기
                    </Link>
                  </li>
                ))}
              </ul>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function OtherOrders({ context }: { context: CsContext }) {
  const { otherOrders } = context;
  const waiting = otherOrders.filter((o) => o.phase === 'preparing');
  const joinable = waiting.filter((o) => o.sameAddress).length;

  return (
    <section
      aria-label="같은 고객의 다른 주문"
      className="flex flex-col gap-1.5"
    >
      <h3 className={CS_TITLE}>
        같은 고객의 다른 주문{' '}
        {waiting.length > 0 && (
          <span className="text-red-600">안 나간 주문 {waiting.length}건</span>
        )}
      </h3>
      {otherOrders.length === 0 ? (
        <p className={MUTED}>없음</p>
      ) : (
        <div className="max-h-52 overflow-y-auto">
          <table className={CS_LIST_TABLE}>
            <thead>
              <tr>
                <th>주문번호</th>
                <th className="w-[90px]">주문일</th>
                <th className="w-[90px]">금액</th>
                <th className="w-[120px]">상태</th>
              </tr>
            </thead>
            <tbody>
              {otherOrders.map((o) => (
                <tr key={o.salesOrderId}>
                  <td className="[overflow-wrap:anywhere]">
                    <CanOpen
                      screen="/cs"
                      fallback={
                        <span title={o.orderNo}>{boardOrderNo(o)}</span>
                      }
                    >
                      <Link
                        target="_blank"
                        rel="noopener noreferrer"
                        className={LIST_LINK}
                        title={o.orderNo}
                        href={`/cs?orderId=${encodeURIComponent(o.salesOrderId)}&orderNo=${encodeURIComponent(o.orderNo)}`}
                      >
                        {boardOrderNo(o)}
                      </Link>
                    </CanOpen>
                  </td>
                  <td className="text-center tabular-nums">
                    {new Date(o.orderedAt).toLocaleDateString('ko-KR', {
                      timeZone: 'Asia/Seoul',
                    })}
                  </td>
                  <td className="text-right tabular-nums">
                    {won(o.totalAmount)}
                  </td>
                  <td>
                    <span
                      className={
                        o.phase === 'preparing' ? 'font-bold' : 'text-[#666]'
                      }
                    >
                      {shipmentPhaseLabel(o.phase)}
                    </span>
                    {o.phase === 'preparing' && o.sameAddress && (
                      <span className="block text-[12px]">같은 배송지</span>
                    )}
                    {o.matchedBy === 'phone' && (
                      <span className={cn(MUTED, 'block')}>연락처가 같음</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {context.moreOtherOrders && (
        <p className={MUTED}>
          최근 {otherOrders.length}건만 표시합니다. 더 오래된 주문이 있습니다.
        </p>
      )}
      {joinable > 0 && (
        <CanOpen screen="/order/consolidation">
          <Link
            target="_blank"
            rel="noopener noreferrer"
            className={cn(LIST_LINK, 'text-[12px]')}
            href="/order/consolidation"
          >
            같은 배송지 {joinable}건 — 묶음정리에서 확인
          </Link>
        </CanOpen>
      )}
    </section>
  );
}

function Notice(props: { text: string | null }) {
  const [edited, setEdited] = useState<string | null>(null);
  if (props.text === null) return null;
  const value = edited ?? props.text;

  return (
    <section aria-label="고객 안내문" className="flex flex-col gap-1.5">
      <h3 className={CS_TITLE}>고객 안내문</h3>
      <textarea
        aria-label="고객 안내문 내용"
        rows={Math.min(8, value.split('\n').length + 1)}
        className={CS_TEXTAREA}
        value={value}
        onChange={(e) => setEdited(e.target.value)}
      />
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className={LIST_SMALL}
          onClick={() => void copyToClipboard(value, '안내문 복사됨')}
        >
          복사
        </button>
        {edited !== null && edited !== props.text && (
          <button
            type="button"
            className={LIST_SMALL}
            onClick={() => setEdited(null)}
          >
            지금 상태로 다시 쓰기
          </button>
        )}
      </div>
    </section>
  );
}

export function CsDetail(props: {
  stage: BoardStageKey;
  item: ProgressItem;
  /** 지금 이 목록에 있다. 다른 단계로 넘어갔으면 아래 상태는 조금 전 것이다 */
  inList: boolean;
  now: Date;
  draft: CsDraft;
  setDraft: SetCsDraft;
  onClose: () => void;
}) {
  const { item, stage } = props;
  const gate = useReadGate(['order.order.read']);
  const order = useCsSalesOrder(item.salesOrderId, gate.enabled);
  const context = useOrderCsContext(item.salesOrderId);
  const notice = props.inList
    ? customerNotice(stage, item, context.data?.boxes, kstToday(props.now))
    : null;
  const me = useMe();
  /** 바뀌었는지 돌려준다 — 늦은 응답이 그 사이 새로 쓴 글을 지웠다고 여기지 않게 한다 */
  const changeDraft = (change: (draft: CsDraft) => CsDraft) => {
    let applied = false;
    props.setDraft(item.salesOrderId, (current) => {
      const next = change(current);
      applied = next !== current;
      return next;
    });
    return applied;
  };
  const historyHref = `/order/history?orderNo=${encodeURIComponent(item.channelOrderId)}`;

  return (
    <div
      role="region"
      aria-label={`${item.orderNo} CS 상세`}
      className="flex flex-col gap-4 whitespace-normal border-t-2 border-t-[#066d9b] bg-white px-4 py-3 text-left text-[13px] leading-[1.5] tracking-[-0.02em] text-[#333]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-[14px]" title={item.orderNo}>
          {boardOrderNo(item)}
        </strong>
        <span className="rounded-[2px] border border-[#dbdbdb] bg-[#f3f3f3] px-1.5 py-0.5 text-[12px]">
          {stateLabel(item.state)}
        </span>
        {!props.inList && (
          <span className="text-xs font-semibold text-red-600">
            현재 목록에 없습니다. 다른 단계로 넘어갔거나 목록 조건에서
            빠졌습니다.
          </span>
        )}
        <span className="ml-auto flex flex-wrap gap-1">
          {item.fulfillmentOrderId && (
            <CanOpen screen="/order/fulfillments">
              <Link
                target="_blank"
                rel="noopener noreferrer"
                className={LIST_SMALL}
                href={fulfillmentDetailHref(
                  item.fulfillmentOrderId,
                  item.shortage?.shipmentId
                )}
              >
                출고주문 상세
              </Link>
            </CanOpen>
          )}
          <CanOpen screen="/cs">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              className={LIST_SMALL}
              href={`/cs?orderId=${encodeURIComponent(item.salesOrderId)}&orderNo=${encodeURIComponent(item.orderNo)}`}
            >
              주문조회
            </Link>
          </CanOpen>
          <CanOpen screen="/order/history">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              className={LIST_SMALL}
              href={historyHref}
            >
              취소·배송지 변경
            </Link>
          </CanOpen>
          <CanOpen screen="/cs/return-exchange">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              className={LIST_SMALL}
              href={`/cs/return-exchange?bucket=all&period=all&q=${encodeURIComponent(item.orderNo)}`}
            >
              반품·교환
            </Link>
          </CanOpen>
          <button type="button" className={LIST_SMALL} onClick={props.onClose}>
            닫기
          </button>
        </span>
      </div>

      <ContactLog
        salesOrderId={item.salesOrderId}
        draft={props.draft.contact}
        onDraft={(contact, requestId, attempt) =>
          changeDraft((d) => withContact(d, contact, requestId, attempt))
        }
      />
      {!me.data?.id &&
        (me.isError ? (
          <RetryLine
            text="담당자를 확인하지 못해 연락을 남길 수 없습니다."
            onRetry={() => void me.refetch()}
          />
        ) : (
          <p role="status" className="text-[12px] text-[#666]">
            담당자를 확인하는 중…
          </p>
        ))}
      <ContactRecords salesOrderId={item.salesOrderId} />

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          {order.data ? (
            <>
              {order.isError && (
                <RetryLine
                  text="새 주문 정보를 확인하지 못했습니다. 아래는 조금 전 값입니다."
                  onRetry={() => void order.refetch()}
                />
              )}
              <section aria-label="고객·배송" className="flex flex-col gap-1.5">
                <h3 className={CS_TITLE}>고객 · 배송</h3>
                <div>
                  <CustomerInfo order={order.data} />
                  <MemoEditor
                    salesOrderId={item.salesOrderId}
                    memo={order.data.memo ?? ''}
                    draft={props.draft.memo}
                    onDraft={(memo, expected) =>
                      changeDraft((d) => withMemo(d, memo, expected))
                    }
                  />
                </div>
              </section>
              <Goods order={order.data} />
            </>
          ) : order.isError || gate.failed ? (
            <RetryLine
              text="주문 정보를 불러오지 못했습니다."
              onRetry={() => void order.refetch()}
            />
          ) : gate.hiddenReason ? (
            <section aria-label="고객·배송" className="flex flex-col gap-1.5">
              <h3 className={CS_TITLE}>고객 · 배송</h3>
              {item.cs && (
                <table className={CS_FORM_TABLE}>
                  <tbody>
                    {contactPeople(item.customerName, item.cs).map((p) => (
                      <tr key={p.who}>
                        <th scope="row">{p.who}</th>
                        <td>
                          {p.name ?? '이름 없음'} ·{' '}
                          {copyable(p.phone, `${p.who} 연락처`)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className={MUTED}>배송지·상품·메모는 {gate.hiddenReason}</p>
            </section>
          ) : (
            <p className={MUTED}>주문 정보를 불러오는 중…</p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {props.inList && item.shortage && (
            <section aria-label="막힌 이유" className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <h3 className={CS_TITLE}>재고 부족</h3>
                <ShortageSplitAction
                  shortage={item.shortage}
                  fulfillmentOrderId={item.fulfillmentOrderId}
                />
              </div>
              <ShortageCell shortage={item.shortage} now={props.now} />
            </section>
          )}
          {context.data ? (
            <>
              {context.isError && (
                <RetryLine
                  text="새 값을 확인하지 못했습니다. 아래는 조금 전 값입니다."
                  onRetry={() => void context.refetch()}
                />
              )}
              <Boxes boxes={context.data.boxes} />
              <OtherOrders context={context.data} />
            </>
          ) : context.isError ? (
            <RetryLine
              text="송장과 다른 주문을 불러오지 못했습니다."
              onRetry={() => void context.refetch()}
            />
          ) : (
            <p className={MUTED}>송장과 다른 주문을 불러오는 중…</p>
          )}
          <Notice text={notice} />
        </div>
      </div>
      {order.data && (
        <OrderFulfillmentSection
          orderId={item.salesOrderId}
          orderNo={item.orderNo}
          fulfillmentOrder={order.data.fulfillmentOrder}
          lineRouteCounts={order.data.lineRouteCounts}
          variant="list"
        />
      )}
    </div>
  );
}
