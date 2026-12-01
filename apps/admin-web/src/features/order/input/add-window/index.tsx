'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { AddressSearchDialog } from '@/components/common/address-search-dialog';
import { CHANNEL } from '@/features/order/history/utils/channel-label';
import { usePermissionCheck } from '@/hooks/use-permission';
import { orders } from '@/lib/api/domains';
import {
  useChangeAllocationTier,
  useCreateSalesOrder,
  useSplitShipment,
} from '@/lib/services/orders';
import { useVariantsBatch } from '@/lib/services/products';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { cn } from '@/lib/utils/ui';
import {
  buildManualOrder,
  describeSaveError,
  generateAddedOrderNo,
} from '../lib/manual-order';
import { prefillOf, type OrderPrefill } from '../lib/prefill-from-order';
import { notifyOrderAdded } from './add-window';
import { findAddedOrderId, finishAddedOrder } from './finish-added-order';
import {
  appendPicks,
  itemOfLine,
  manualLinesOf,
  newItem,
  withAmount,
  withPick,
  withQuantity,
  type AddItem,
  type AddItemPick,
} from './items';
import { ProductPicker } from './product-picker';

const REASONS = [
  '배송 실수',
  '단순교환',
  '매칭실수',
  '배송지입력실수',
  '상품누락',
  '상품불량',
  '샘플발송',
  '서비스제공',
  '입고실수',
  '주문입력실수',
  '출고검수불량',
  '파손',
];
const INPUT =
  'h-[22px] w-full rounded-[3px] border border-[#ccc] bg-white px-2.5 text-[11px] font-bold text-[#555] disabled:bg-[#eee]';
const BUTTON =
  'inline-flex h-[30px] items-center rounded-[3px] border px-2.5 text-[12px] disabled:cursor-not-allowed disabled:opacity-50';
const BLUE = 'border-[#2e6da4] bg-[#337ab7] text-white hover:bg-[#286090]';
const WHITE = 'border-[#ccc] bg-white text-[#333] hover:bg-[#e6e6e6]';
const RED = 'border-[#d43f3a] bg-[#d9534f] text-white hover:bg-[#c9302c]';
const ADDON =
  'h-[22px] shrink-0 rounded-r-[3px] border border-l-0 border-[#ccc] bg-white px-1.5 text-[11px] text-[#333] hover:bg-[#e6e6e6] disabled:opacity-50';

const todayKst = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

type Recipient = OrderPrefill['recipient'];

/** 주문내역의 추가주문생성 창 */
export default function OrderAddWindow({
  orderId,
  lineId,
}: {
  orderId: string;
  lineId?: string;
}) {
  const query = useQuery({
    queryKey: ['sales-orders', 'copy', orderId],
    queryFn: () => orders.salesOrders.getSalesOrderForCopy(orderId),
    staleTime: Infinity,
    gcTime: 0,
  });
  // 원문을 한 번 받았으면 나중에 다시 가려져도 입력하던 폼을 비우지 않는다
  const [source, setSource] = useState<{
    prefill: OrderPrefill;
    masked: boolean;
  } | null>(null);

  useEffect(() => {
    const { data } = query;

    if (data) {
      setSource((prev) =>
        prev && (!prev.masked || data.masked)
          ? prev
          : { prefill: prefillOf(data.order, lineId), masked: data.masked }
      );
    }
  }, [query, lineId]);

  const variantId = source?.prefill.line?.variantId;
  const variants = useVariantsBatch(variantId ? [variantId] : [], true);
  const ready = source !== null && (!variantId || !variants.isPending);

  return (
    <div className="flex min-h-screen flex-col bg-white text-[11px] text-[#333]">
      <header className="flex h-[38px] shrink-0 items-center bg-[#00325c] px-4 text-[12px] text-white">
        주문정보 입력
      </header>
      <main className="flex-1 px-4 pt-2.5 pb-6">
        {query.isError && !source ? (
          <p role="alert" className="py-10 text-center text-[12px]">
            원래 주문을 불러오지 못했습니다.{' '}
            <button
              type="button"
              className="underline"
              onClick={() => void query.refetch()}
            >
              다시 시도
            </button>
          </p>
        ) : ready ? (
          <AddForm
            key={source.masked ? 'masked' : 'open'}
            prefill={source.prefill}
            masked={source.masked}
            optionText={variants.data?.get(variantId ?? '')?.optionLabel ?? ''}
          />
        ) : (
          <p role="status" className="py-10 text-center text-[12px]">
            원래 주문을 불러오는 중입니다.
          </p>
        )}
      </main>
      <footer className="h-[38px] shrink-0 bg-[#00325c]" />
    </div>
  );
}

function AddForm({
  prefill,
  masked,
  optionText,
}: {
  prefill: OrderPrefill;
  masked: boolean;
  optionText: string;
}) {
  const create = useCreateSalesOrder();
  const changeTier = useChangeAllocationTier();
  const split = useSplitShipment();
  const { canRun } = usePermissionCheck();
  const canHold = canRun(useChangeAllocationTier);
  const canSplit = canRun(useSplitShipment);

  const [orderDate, setOrderDate] = useState(todayKst);
  const [orderNo, setOrderNo] = useState(() =>
    generateAddedOrderNo(prefill.orderNo)
  );
  const [reason, setReason] = useState('');
  const [buyer, setBuyer] = useState(
    masked ? { name: '', phone: '', email: '' } : prefill.buyer
  );
  const [recipient, setRecipient] = useState<Recipient>(
    masked
      ? {
          name: '',
          phone: '',
          zip: '',
          addr1: '',
          addr2: '',
          msg: '',
          customsCode: '',
        }
      : prefill.recipient
  );
  const [linkMember, setLinkMember] = useState(true);
  const [memo, setMemo] = useState('');
  const [items, setItems] = useState<AddItem[]>(() => [
    prefill.line ? itemOfLine(prefill.line, optionText) : newItem(),
  ]);
  const [hold, setHold] = useState(false);
  const [happo, setHappo] = useState(true);
  const [busy, setBusy] = useState<'save' | 'keep' | null>(null);
  const [saved, setSaved] = useState(false);
  const [unanswered, setUnanswered] = useState<CreateSalesOrderDto | null>(
    null
  );
  const [problems, setProblems] = useState<string[]>([]);
  const [addressOpen, setAddressOpen] = useState(false);
  const [picking, setPicking] = useState<{ itemId: string | null } | null>(
    null
  );

  // 응답을 못 받은 저장은 같은 내용으로만 다시 보낸다
  const locked = busy !== null || saved || unanswered !== null;
  const baseMemo = `${reason ? `[${reason}] ` : ''}${prefill.orderNo} 추가 주문`;
  const sameAsBuyer =
    recipient.name === buyer.name && recipient.phone === buyer.phone;

  const patchItem = (id: string, next: (item: AddItem) => AddItem) =>
    setItems((prev) =>
      prev.map((item) => (item.id === id ? next(item) : item))
    );

  const pick = (picks: AddItemPick[]) => {
    const target = picking?.itemId;

    if (target) {
      patchItem(target, (item) => withPick(item, picks[0]));
    } else {
      setItems((prev) => appendPicks(prev, picks));
    }

    setPicking(null);
  };

  /** 응답을 못 받은 저장을 다시 보냈는데 이미 있다고 하면 그 주문을 이어서 쓴다 */
  const createOnce = async (payload: CreateSalesOrderDto, retry: boolean) => {
    try {
      return (await create.mutateAsync(payload)).id;
    } catch (error) {
      const existing =
        retry && describeSaveError(error).kind === 'duplicate'
          ? await findAddedOrderId(payload)
          : null;

      if (existing) {
        return existing;
      }

      throw error;
    }
  };

  const save = async (mode: 'save' | 'keep') => {
    if (busy !== null || saved) {
      return;
    }

    let payload = unanswered;

    if (!payload) {
      const built = buildManualOrder({
        orderNo,
        customerId: linkMember ? prefill.customerId : undefined,
        buyer,
        recipient: {
          name: recipient.name,
          phone: recipient.phone,
          postalCode: recipient.zip,
          roadAddress: recipient.addr1,
          detailAddress: recipient.addr2,
          deliveryNote: recipient.msg,
          personalCustomsCode: recipient.customsCode,
        },
        lines: manualLinesOf(items),
        memo: [baseMemo, memo.trim()].filter(Boolean).join('\n'),
        orderDate: orderDate === todayKst() ? undefined : orderDate,
      });

      if (!built.payload) {
        setProblems(built.issues.map((issue) => issue.message));

        return;
      }

      payload = built.payload;
    }

    setProblems([]);
    setBusy(mode);

    let createdId: string;

    try {
      createdId = await createOnce(payload, unanswered !== null);
      setUnanswered(null);
    } catch (error) {
      const { kind, message } = describeSaveError(error);

      setUnanswered(kind === 'retry' ? payload : null);
      setProblems([message]);
      setBusy(null);

      return;
    }

    const after: string[] = [];

    try {
      await finishAddedOrder(
        createdId,
        { separate: !happo && payload.lines.length > 1, hold },
        { split: split.mutateAsync, changeTier: changeTier.mutateAsync }
      );
    } catch (error) {
      after.push(
        `주문 ${orderNo}은 저장했지만 상자 나누기나 보류를 끝내지 못했습니다. 주문내역에서 주문나누기·보류하기를 눌러 주세요. (${error instanceof Error ? error.message : '응답 없음'})`
      );
    }

    notifyOrderAdded(orderNo);
    setBusy(null);

    if (mode === 'keep') {
      toast.success(`주문 ${orderNo}을 저장했습니다.`);
      setProblems(after);
      setOrderNo(generateAddedOrderNo(prefill.orderNo));
      setRecipient((prev) => ({ ...prev, msg: '' }));
      setMemo('');
      setHold(false);
      setItems([newItem()]);

      return;
    }

    setSaved(true);

    if (after.length > 0) {
      setProblems(after);

      return;
    }

    window.close();
  };

  const person = (key: keyof Recipient) => ({
    className: INPUT,
    value: recipient[key],
    disabled: locked,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setRecipient((prev) => ({ ...prev, [key]: e.target.value })),
  });
  const payer = (key: keyof typeof buyer) => ({
    className: INPUT,
    value: buyer[key],
    disabled: locked,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setBuyer((prev) => ({ ...prev, [key]: e.target.value })),
  });

  return (
    <>
      <div className="sticky top-0 z-10 mb-2.5 bg-white pb-1">
        <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <label
            className="flex items-center gap-1"
            title={canHold ? undefined : '권한 없음'}
          >
            <input
              type="checkbox"
              checked={hold}
              disabled={locked || !canHold}
              onChange={(e) => setHold(e.target.checked)}
            />
            보류하기
          </label>
          <label
            className="flex items-center gap-1"
            title={
              canSplit ? '끄면 상품마다 다른 상자로 보냅니다.' : '권한 없음'
            }
          >
            <input
              type="checkbox"
              checked={happo}
              disabled={locked || !canSplit}
              onChange={(e) => setHappo(e.target.checked)}
            />
            합포하기
          </label>
          <button
            type="button"
            className={cn(BUTTON, BLUE)}
            disabled={locked}
            onClick={() => setPicking({ itemId: null })}
          >
            복수상품선택
          </button>
          {canRun(useCreateSalesOrder) && (
            <>
              <button
                type="button"
                className={cn(BUTTON, BLUE)}
                disabled={busy !== null || saved}
                onClick={() => void save('save')}
              >
                {busy === 'save' ? '처리중...' : '저장'}
              </button>
              <button
                type="button"
                className={cn(BUTTON, WHITE, 'ml-1.5')}
                disabled={busy !== null || saved}
                onClick={() => void save('keep')}
              >
                {busy === 'keep' ? '처리중...' : '정보유지후계속'}
              </button>
            </>
          )}
          <button
            type="button"
            className={cn(BUTTON, RED)}
            disabled={busy !== null}
            onClick={() => window.close()}
          >
            닫기
          </button>
        </div>
        {saved && problems.length === 0 && (
          <p role="status" className="pt-1 text-right font-bold">
            저장되었습니다. 이 창을 닫아 주세요.
          </p>
        )}
        {problems.length > 0 && (
          <div
            role="alert"
            className="mt-1.5 rounded-[2px] border border-[#ebccd1] bg-[#f2dede] px-4 py-2 text-[12px] text-[#a94442]"
          >
            {problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
          </div>
        )}
        {masked && (
          <p role="alert" className="mt-1.5 text-[12px] text-[#c20000]">
            고객 정보가 가려져 있어 채우지 못했습니다. 직접 입력하거나 원문을 본
            뒤 다시 눌러 주세요.
          </p>
        )}
      </div>

      <div className="grid gap-x-20 lg:grid-cols-2">
        <div className="space-y-2">
          <Pair>
            <Row label="주문일자" required>
              <input
                type="date"
                aria-label="주문일자"
                className={cn(INPUT, 'w-[205px] text-center')}
                max={todayKst()}
                value={orderDate}
                disabled={locked}
                onChange={(e) => setOrderDate(e.target.value || todayKst())}
              />
            </Row>
            <Row label="판매처" required>
              <div className={cn(INPUT, 'bg-[#eee] leading-5')}>
                수기·기타 (원래{' '}
                {CHANNEL[prefill.salesChannel] ?? prefill.salesChannel})
              </div>
            </Row>
          </Pair>
          <Pair>
            <Row label="판매처주문번호" required>
              <input
                aria-label="판매처주문번호"
                className={INPUT}
                value={orderNo}
                disabled={locked}
                onChange={(e) => setOrderNo(e.target.value)}
              />
            </Row>
            <Row label="추가 사유">
              <select
                aria-label="추가 사유"
                className={cn(INPUT, 'px-1.5')}
                value={reason}
                disabled={locked}
                onChange={(e) => setReason(e.target.value)}
              >
                <option value="">선택 안 함</option>
                {REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Row>
          </Pair>
          <p className="pl-[94px] leading-4 font-bold">
            <span className="text-[#f00]">
              저장하면 새 주문 1건이 생깁니다. 원래 주문은 바뀌지 않습니다.
            </span>
            <br />
            같은 주문번호로는 한 번만 저장됩니다.
          </p>
          <Row label="상세요구사항">
            <textarea
              aria-label="상세요구사항"
              className={cn(INPUT, 'h-[60px] resize-none py-1')}
              value={recipient.msg}
              disabled={locked}
              onChange={(e) =>
                setRecipient((prev) => ({ ...prev, msg: e.target.value }))
              }
            />
          </Row>

          <div className="h-3" />
          <Pair>
            <Row label="주문자">
              <input aria-label="주문자" {...payer('name')} />
            </Row>
            <Row label="주문자휴대폰">
              <input aria-label="주문자휴대폰" {...payer('phone')} />
            </Row>
          </Pair>
          <Pair>
            <Row label="주문자이메일">
              <input aria-label="주문자이메일" {...payer('email')} />
            </Row>
            <Row label="회원">
              {prefill.customerId ? (
                <label className="flex h-[22px] items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={linkMember}
                    disabled={locked}
                    onChange={(e) => setLinkMember(e.target.checked)}
                  />
                  원래 주문의 회원으로 저장
                </label>
              ) : (
                <span className="leading-[22px]">비회원 주문</span>
              )}
            </Row>
          </Pair>
          <Pair>
            <Row label="수령자" required>
              <input aria-label="수령자" {...person('name')} />
            </Row>
            <Row label="">
              <label className="flex h-[22px] items-center gap-1.5 rounded-[3px] border border-[#ccc] bg-[#eee] px-2.5 font-bold">
                <input
                  type="checkbox"
                  checked={sameAsBuyer}
                  disabled={locked || sameAsBuyer}
                  onChange={() =>
                    setRecipient((prev) => ({
                      ...prev,
                      name: buyer.name,
                      phone: buyer.phone,
                    }))
                  }
                />
                주문자와 정보같음
              </label>
            </Row>
          </Pair>
          <Pair>
            <Row label="휴대폰" required>
              <input aria-label="휴대폰" {...person('phone')} />
            </Row>
            <Row label="우편번호" required>
              <div className="flex">
                <input
                  aria-label="우편번호"
                  {...person('zip')}
                  className={cn(INPUT, 'rounded-r-none')}
                />
                <button
                  type="button"
                  className={ADDON}
                  disabled={locked}
                  onClick={() => setAddressOpen(true)}
                >
                  검색
                </button>
              </div>
            </Row>
          </Pair>
          <Row label="주소" required>
            <input aria-label="주소" {...person('addr1')} />
          </Row>
          <Row label="주소2" required>
            <input
              aria-label="주소2"
              placeholder="없으면 '없음'"
              {...person('addr2')}
            />
          </Row>
          {prefill.recipient.customsCode && (
            <Row label="통관부호">
              <input aria-label="통관부호" {...person('customsCode')} />
            </Row>
          )}
          <div className="h-3" />
          <Row label="메모">
            <p className="mb-1 leading-[22px]">{baseMemo}</p>
            <textarea
              aria-label="메모"
              className={cn(INPUT, 'h-[60px] resize-none py-1')}
              value={memo}
              disabled={locked}
              onChange={(e) => setMemo(e.target.value)}
            />
          </Row>
        </div>

        <div>
          {items.map((item, i) => (
            <div key={item.id} className="mb-4 space-y-2">
              <Row label={`${i + 1}. 판매처상품명`} required={i === 0}>
                <div className="flex">
                  <input
                    aria-label={`${i + 1}번 판매처상품명`}
                    readOnly
                    className={cn(INPUT, 'cursor-pointer rounded-r-none')}
                    value={item.name}
                    disabled={locked}
                    onClick={() => setPicking({ itemId: item.id })}
                  />
                  <button
                    type="button"
                    className={ADDON}
                    disabled={locked}
                    onClick={() => setPicking({ itemId: item.id })}
                  >
                    상품검색
                  </button>
                </div>
              </Row>
              <Row
                label={
                  <>
                    {i > 0 && (
                      <button
                        type="button"
                        aria-label={`${i + 1}번 상품 칸 삭제`}
                        className="mr-1 inline-flex align-middle text-[#f00]"
                        disabled={locked}
                        onClick={() =>
                          setItems((prev) =>
                            prev.filter((other) => other.id !== item.id)
                          )
                        }
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                    상품옵션
                  </>
                }
              >
                <div className={cn(INPUT, 'bg-[#eee] leading-5')}>
                  {item.variantId ? item.optionText || '단일상품' : ''}
                </div>
              </Row>
              <Pair>
                <Row label="수량" required={i === 0}>
                  <Unit unit="개">
                    <input
                      aria-label={`${i + 1}번 수량`}
                      inputMode="numeric"
                      className={cn(INPUT, 'rounded-r-none text-right')}
                      value={item.quantity}
                      disabled={locked}
                      onChange={(e) =>
                        patchItem(item.id, (prev) =>
                          withQuantity(prev, e.target.value)
                        )
                      }
                    />
                  </Unit>
                </Row>
                <Row label="금액" required={i === 0}>
                  <Unit unit="원">
                    <input
                      aria-label={`${i + 1}번 금액`}
                      inputMode="numeric"
                      className={cn(INPUT, 'rounded-r-none text-right')}
                      value={
                        item.amount && Number(item.amount).toLocaleString()
                      }
                      disabled={locked}
                      onChange={(e) =>
                        patchItem(item.id, (prev) =>
                          withAmount(prev, e.target.value)
                        )
                      }
                    />
                  </Unit>
                </Row>
              </Pair>
            </div>
          ))}
          <div className="flex justify-center gap-1 pt-2">
            <button
              type="button"
              className={cn(BUTTON, BLUE)}
              disabled={locked}
              onClick={() => setPicking({ itemId: null })}
            >
              복수상품선택
            </button>
            <button
              type="button"
              className={cn(BUTTON, BLUE)}
              disabled={locked}
              onClick={() => setItems((prev) => [...prev, newItem()])}
            >
              등록칸추가
            </button>
          </div>
        </div>
      </div>

      <AddressSearchDialog
        open={addressOpen}
        onOpenChange={setAddressOpen}
        onSelect={({ zipcode, address }) =>
          setRecipient((prev) => ({ ...prev, zip: zipcode, addr1: address }))
        }
      />
      {picking && (
        <ProductPicker
          multi={picking.itemId === null}
          initialKeyword={
            items.find((item) => item.id === picking.itemId)?.name ?? ''
          }
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
    </>
  );
}

function Pair({ children }: { children: ReactNode }) {
  return <div className="grid gap-2 sm:grid-cols-2">{children}</div>;
}

function Unit({ unit, children }: { unit: string; children: ReactNode }) {
  return (
    <div className="flex">
      {children}
      <span className="h-[22px] shrink-0 rounded-r-[3px] border border-l-0 border-[#ccc] bg-[#eee] px-1.5 leading-5">
        {unit}
      </span>
    </div>
  );
}

function Row({
  label,
  required = false,
  children,
}: {
  label: ReactNode;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start">
      <span
        className={cn(
          'w-[94px] shrink-0 pr-2 text-right leading-[22px] font-bold',
          required && 'text-[#f00]'
        )}
      >
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
