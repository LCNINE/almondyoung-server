'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import {
  ListDialog,
} from '@/features/order/history/components/list/list-dialog';
import { useOrderReturnable, useRequestCustomerReturn } from '@/lib/services/customer-returns';
import { useMedusaOrderById } from '@/lib/services/medusa-customers/queries';
import type { CustomerReturnKind } from '@/lib/types/dto/customer-returns';
import { RETURN_FEE_BEARER_LABELS, RETURN_KIND_LABELS } from '../../customer-return-labels';
import {
  buildReturnRequestBody,
  reasonOptionsFor,
  returnRejectMessage,
  windowOverrideNeeded,
  withKind,
  type ReturnRequestForm,
} from '../../return-request-form';

const KINDS: CustomerReturnKind[] = ['return', 'exchange'];

interface Props {
  /** Medusa 주문 id (주문 목록 행의 channelOrderId) */
  orderId: string;
  onClose: () => void;
}

/** 열 때마다 새로 마운트되어야 request_id 가 한 번 만들어진다 — 부모는 열렸을 때만 그린다 */
export function RequestReturnDialog({ orderId, onClose }: Props) {
  // N8: 같은 제출을 다시 눌러도 같은 반품이 되게 열 때 한 번만 만든다
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState<ReturnRequestForm>({
    kind: 'return',
    quantities: {},
    reason: '',
    note: '',
    feeBearer: null,
    windowOverrideReason: '',
  });
  const [error, setError] = useState<string | null>(null);

  const returnableQ = useOrderReturnable(orderId);
  const orderQ = useMedusaOrderById(orderId);
  const request = useRequestCustomerReturn();

  const returnable = returnableQ.data;
  const lines = (returnable?.items ?? []).filter((i) => i.returnable_quantity > 0);
  const exchange = form.kind === 'exchange';
  const nameOf = (itemId: string) => {
    const it = orderQ.data?.order?.items?.find((x) => x.id === itemId);
    if (!it) return itemId;
    return [it.product_title ?? it.title, it.variant_title].filter(Boolean).join(' · ');
  };

  const loading = returnableQ.isLoading || orderQ.isLoading;
  const needsOverride = returnable ? windowOverrideNeeded(form, returnable, new Date()) : false;

  const patch = (p: Partial<ReturnRequestForm>) => {
    setError(null);
    setForm((f) => ({ ...f, ...p }));
  };

  const changeKind = (kind: CustomerReturnKind) => {
    if (!returnable) return;
    setError(null);
    setForm((f) => withKind(f, kind, returnable));
  };

  const submit = () => {
    if (!returnable) return;
    const built = buildReturnRequestBody(form, returnable, requestId, new Date());
    if (!built.ok) {
      setError(built.error);
      return;
    }
    request.mutate(
      { orderId, body: built.body },
      {
        onSuccess: () => {
          toast.success(
            `${RETURN_KIND_LABELS[form.kind]}을 접수했습니다 — 반품·교환 목록에는 5분 안에 나타납니다`
          );
          onClose();
        },
        onError: (e) => setError(returnRejectMessage(e)),
      }
    );
  };

  const ready = !loading && !returnableQ.isError && !!returnable;
  const canRequest = ready && lines.length > 0;

  return (
    <ListDialog
      title="반품·교환 접수"
      className="sm:max-w-[640px]"
      locked={request.isPending}
      onClose={onClose}
      footer={
        <>
          {canRequest && (
            <button type="button" className={LIST_BUTTON_PRIMARY} onClick={submit} disabled={request.isPending}>
              {request.isPending ? '접수 중…' : '접수'}
            </button>
          )}
          <button type="button" className={LIST_BUTTON} onClick={onClose} disabled={request.isPending}>
            닫기
          </button>
        </>
      }
    >
      {loading ? (
        <p className="py-6 text-center">불러오는 중</p>
      ) : !ready ? (
        <p role="alert" className="py-6 text-center text-[#c20000]">
          {returnRejectMessage(returnableQ.error)}
        </p>
      ) : lines.length === 0 ? (
        <div className="py-6 text-center">
          <p className="font-bold">배송완료된 상품만 반품 접수할 수 있습니다.</p>
          <p className="text-[#666]">배송 중이거나 이미 반품 접수한 상품은 보이지 않습니다.</p>
        </div>
      ) : (
        <>
          <table className={LIST_FORM_TABLE}>
            <tbody>
              <tr>
                <th>접수 구분</th>
                <td>
                  <RadioGroup
                    className="flex gap-4"
                    value={form.kind}
                    onValueChange={(v) => changeKind(v === 'exchange' ? 'exchange' : 'return')}
                  >
                    {KINDS.map((k) => (
                      <label key={k} className="flex items-center gap-1">
                        <RadioGroupItem value={k} />
                        {RETURN_KIND_LABELS[k]}
                      </label>
                    ))}
                  </RadioGroup>
                </td>
              </tr>
              <tr>
                <th className="align-top">상품 수량</th>
                <td>
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {lines.map((l) => (
                      <div key={l.item_id} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 break-words">{nameOf(l.item_id)}</span>
                        <input
                          type="number"
                          min={0}
                          max={l.returnable_quantity}
                          aria-label={`${nameOf(l.item_id)} 수량`}
                          disabled={exchange && !l.exchangeable}
                          className={`${LIST_INPUT} w-16 px-1 text-right`}
                          value={form.quantities[l.item_id] ?? 0}
                          onChange={(e) =>
                            patch({
                              quantities: { ...form.quantities, [l.item_id]: Number(e.target.value) || 0 },
                            })
                          }
                        />
                        <span className="w-[110px]">
                          {exchange && !l.exchangeable ? '교환 불가(인쇄 상품)' : `/ ${l.returnable_quantity}개`}
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="mt-1 text-[#666]">돌려받을 수량을 넣어 주세요. 0인 상품은 그대로 둡니다.</p>
                </td>
              </tr>
              <tr>
                <th>사유</th>
                <td>
                  <select
                    aria-label="사유"
                    className={`${LIST_INPUT} w-[200px]`}
                    value={form.reason}
                    onChange={(e) => patch({ reason: e.target.value })}
                  >
                    <option value="" disabled>
                      사유 선택
                    </option>
                    {reasonOptionsFor(form.kind).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  {form.reason === 'other' && exchange && (
                    <p className="mt-1 text-[#666]">교환 배송비는 판매자가 부담합니다.</p>
                  )}
                </td>
              </tr>
              {form.reason === 'other' && !exchange && (
                <tr>
                  <th>배송비 부담</th>
                  <td>
                    <RadioGroup
                      className="flex gap-4"
                      value={form.feeBearer ?? ''}
                      onValueChange={(v) => patch({ feeBearer: v === 'customer' || v === 'seller' ? v : null })}
                    >
                      {(['customer', 'seller'] as const).map((b) => (
                        <label key={b} className="flex items-center gap-1">
                          <RadioGroupItem value={b} />
                          {RETURN_FEE_BEARER_LABELS[b]}
                        </label>
                      ))}
                    </RadioGroup>
                  </td>
                </tr>
              )}
              {needsOverride && (
                <tr>
                  <th className="align-top">기한 넘김 사유</th>
                  <td>
                    <input
                      aria-label="기한 넘김 사유"
                      className={`${LIST_INPUT} w-full`}
                      value={form.windowOverrideReason}
                      onChange={(e) => patch({ windowOverrideReason: e.target.value })}
                    />
                    <p className="mt-1 text-[#666]">반품 기한이 지난 상품이 들어 있습니다.</p>
                  </td>
                </tr>
              )}
              <tr>
                <th className="align-top">
                  <label htmlFor="return-note">메모</label>
                </th>
                <td>
                  <textarea
                    id="return-note"
                    rows={3}
                    className="my-1 block w-full rounded-[2px] border border-[#b6bec6] px-2.5 py-1.5 outline-none focus:border-[#555]"
                    value={form.note}
                    onChange={(e) => patch({ note: e.target.value })}
                  />
                </td>
              </tr>
            </tbody>
          </table>
          {error && (
            <p role="alert" className="mt-3 text-[#c20000]">
              {error}
            </p>
          )}
        </>
      )}
    </ListDialog>
  );
}
