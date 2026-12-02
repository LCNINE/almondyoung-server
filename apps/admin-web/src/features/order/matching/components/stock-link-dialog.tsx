'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useDebounced } from '@/hooks/use-debounced';
import { useSkuSearch } from '@/lib/services/inventory';
import {
  useChangeMatchingStrategy,
  useResolveMatching,
} from '@/lib/services/matching';
import { useAssignLineComposition } from '@/lib/services/orders/line-composition';
import type { OrderLineDto } from '@/lib/types/dto/matching';
import { cn } from '@/lib/utils/cn';
import {
  compositionErrorView,
  type CompositionErrorView,
  type LineCompositionTarget,
} from '../../line-composition/line-composition-view';
import {
  addPicked,
  pickedFromComposition,
  removePicked,
  setPickedQuantity,
  toCompositionItems,
  type PickedSku,
} from '../../line-composition/picked-skus';
import { shouldChangeStrategyForVoid } from '../lib/matching-save-route';
import { stockLinkSaveState } from '../lib/stock-link-rules';
import {
  MATCHING_STOCK_POLICY,
  useSaveSkuComposition,
} from '../lib/use-save-sku-composition';
import {
  CHECK_LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SMALL_BUTTON,
} from './mockup-styles';

export type StockLinkTarget =
  | {
      mode: 'variant';
      line: OrderLineDto;
      label: string;
      searchSeed: string;
    }
  | {
      mode: 'line';
      target: LineCompositionTarget;
      label: string;
      searchSeed: string;
    };

const SEARCH_LIMIT = 20;

function initialPicked(target: StockLinkTarget): PickedSku[] {
  if (target.mode === 'line') {
    return pickedFromComposition(target.target.composition);
  }

  return target.line.matchedSkus.map((sku) => ({
    skuId: sku.skuId,
    skuName: sku.skuName,
    skuCode: sku.skuCode,
    quantity: sku.quantity,
  }));
}

function initiallyVoided(target: StockLinkTarget): boolean {
  return (
    target.mode === 'variant' &&
    target.line.matchingStatus === 'matched' &&
    target.line.matchingStrategy === 'void'
  );
}

function hadLinkedSkus(target: StockLinkTarget): boolean {
  return (
    target.mode === 'variant' &&
    target.line.matchingStatus === 'matched' &&
    target.line.matchingStrategy === 'variant' &&
    target.line.matchedSkus.length > 0
  );
}

function voidBlockedReason(target: StockLinkTarget): string | null {
  if (target.mode === 'line') {
    return '이 주문 한 건만 재고 안 쓰는 상품으로 바꿀 수는 없습니다';
  }

  return target.line.matchingId
    ? null
    : '재고 상품을 먼저 연결해야 고를 수 있습니다';
}

const skuLabel = (name: string, code?: string) => (
  <span>
    {name}
    {code && <span className={cn(MUTED, 'ml-1')}>[{code}]</span>}
  </span>
);

export function StockLinkDialog({
  target,
  onClose,
  onSaved,
}: {
  target: StockLinkTarget;
  onClose: () => void;
  onSaved?: (variantId: string) => void;
}) {
  const saveComposition = useSaveSkuComposition();
  const changeStrategy = useChangeMatchingStrategy();
  const resolveMatching = useResolveMatching();
  const assign = useAssignLineComposition();

  const [voided, setVoided] = useState(() => initiallyVoided(target));
  const [picked, setPicked] = useState<PickedSku[]>(() =>
    initialPicked(target)
  );
  const [query, setQuery] = useState(target.searchSeed);
  const [error, setError] = useState<CompositionErrorView | null>(null);

  const debounced = useDebounced(query.trim(), 350);
  const { data: searchResult, isLoading: searching } = useSkuSearch(
    debounced,
    1,
    SEARCH_LIMIT
  );
  const hits = (searchResult?.items ?? []).filter(
    (sku) => !picked.some((item) => item.skuId === sku.id)
  );

  const saving =
    saveComposition.isPending ||
    changeStrategy.isPending ||
    resolveMatching.isPending ||
    assign.isPending;
  const blockedReason = voidBlockedReason(target);
  const { canSave, hint } = stockLinkSaveState({
    mode: target.mode,
    voided,
    pickedCount: picked.length,
    hadLink: hadLinkedSkus(target),
  });

  const title =
    target.mode === 'line' ? '이 주문만 다르게 내보내기' : '재고 상품 연결';
  const scope =
    target.mode === 'line'
      ? '이 주문 한 건에만 적용. 위 상품 설정은 그대로'
      : '이 상품이 들어간 모든 주문과 앞으로 들어올 주문에 적용';

  const close = () => {
    if (!saving) onClose();
  };

  const add = (sku: { id: string; name: string; code: string }) => {
    const result = addPicked(picked, sku);

    if (result.ok) setPicked(result.list);
  };

  const saveVariant = async (line: OrderLineDto) => {
    if (voided) {
      if (!line.matchingId) return;

      if (shouldChangeStrategyForVoid(line.matchingStatus)) {
        await changeStrategy.mutateAsync({
          id: line.matchingId,
          data: { strategy: 'void' },
        });
      } else {
        await resolveMatching.mutateAsync({
          id: line.matchingId,
          data: {
            ignore: false,
            resolveAsVoid: true,
            strategy: 'void',
            stockPolicy: MATCHING_STOCK_POLICY,
            isGift: false,
          },
        });
      }

      toast.success('재고 안 쓰는 상품으로 저장했습니다.');
      onClose();

      return;
    }

    await saveComposition.save(
      line,
      picked.map((sku) => ({ skuId: sku.skuId, quantity: sku.quantity }))
    );
    toast.success('재고 상품 연결을 저장했습니다.');

    if (picked.length > 0) onSaved?.(line.variantId);

    onClose();
  };

  const saveLine = async (line: LineCompositionTarget) => {
    try {
      await assign.mutateAsync({
        salesOrderId: line.salesOrderId,
        salesOrderLineId: line.salesOrderLineId,
        body: { items: toCompositionItems(picked) },
      });
      toast.success('이 주문의 재고 상품을 저장했습니다.');
      onClose();
    } catch (e) {
      setError(compositionErrorView(e));
    }
  };

  const save = async () => {
    setError(null);

    if (target.mode === 'line') {
      await saveLine(target.target);

      return;
    }

    try {
      await saveVariant(target.line);
    } catch {
      toast.error('재고 상품 연결을 저장하지 못했습니다. 다시 시도해 주세요.');
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[86vh] w-[600px] max-w-[92%] flex-col gap-0 rounded-[4px] border-0 p-0 text-[13px] text-[#333] shadow-[0_8px_30px_rgba(0,0,0,0.25)] sm:max-w-[600px]"
      >
        <div className="flex items-center justify-between border-b-2 border-b-[#066d9b] px-[18px] py-3.5">
          <DialogTitle className="text-[15px] font-bold">{title}</DialogTitle>
          <button type="button" className={SMALL_BUTTON} onClick={close}>
            닫기
          </button>
        </div>

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[18px] py-3.5">
          <div className="border border-[#ddd] bg-[#f8f8f8] px-2.5 py-2">
            {target.label}
            <div className={cn(MUTED, 'mt-0.5')}>{scope}</div>
          </div>

          <div>
            <label
              className={cn(
                CHECK_LABEL,
                blockedReason && 'cursor-not-allowed text-[#999]'
              )}
            >
              <input
                type="checkbox"
                checked={voided}
                disabled={!!blockedReason}
                onChange={(e) => setVoided(e.target.checked)}
              />
              재고 안 쓰는 상품 (증정·서비스 등 재고를 빼지 않음)
            </label>
            {blockedReason && (
              <div className={cn(MUTED, 'mt-0.5')}>{blockedReason}</div>
            )}
          </div>

          {!voided && (
            <>
              <div>
                <label
                  htmlFor="stock-link-search"
                  className="mb-1.5 block font-bold"
                >
                  재고 상품 검색
                </label>
                <input
                  id="stock-link-search"
                  type="text"
                  placeholder="재고 상품명이나 바코드"
                  className="box-border h-[30px] w-full rounded-[3px] border border-[#bbb] px-2 text-[13px]"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <div
                  aria-label="재고 상품 검색 결과"
                  className="max-h-[150px] overflow-y-auto border border-t-0 border-[#ddd]"
                >
                  {debounced && searching && (
                    <div className={cn(MUTED, 'px-2 py-1.5')}>찾는 중</div>
                  )}
                  {debounced && !searching && hits.length === 0 && (
                    <div className={cn(MUTED, 'px-2 py-1.5')}>
                      검색 결과가 없습니다.
                    </div>
                  )}
                  {hits.map((sku) => (
                    <div
                      key={sku.id}
                      className="flex items-center justify-between border-t border-[#eee] px-2 py-1.5"
                    >
                      {skuLabel(sku.name, sku.code)}
                      <button
                        type="button"
                        className={SMALL_BUTTON}
                        aria-label={`${sku.name} 추가`}
                        onClick={() => add(sku)}
                      >
                        추가
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-0.5 font-bold">
                  판매처 상품 1개를 팔면 창고에서 나가는 재고 상품
                </div>
                <div className={cn(MUTED, 'mb-1.5')}>
                  세트면 여러 개를 넣고, 잘못 넣은 건 빼기로 지웁니다
                </div>
                {picked.length === 0 ? (
                  <div
                    className={cn(
                      MUTED,
                      'border border-dashed border-[#bbb] p-2'
                    )}
                  >
                    위에서 재고 상품을 추가하세요
                  </div>
                ) : (
                  <ul aria-label="나가는 재고 상품">
                    {picked.map((sku) => (
                      <li
                        key={sku.skuId}
                        className="mb-1 flex items-center justify-between border border-[#ddd] px-2 py-1.5"
                      >
                        {skuLabel(sku.skuName, sku.skuCode)}
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            className={SMALL_BUTTON}
                            aria-label={`${sku.skuName} 수량 줄이기`}
                            onClick={() =>
                              setPicked(
                                setPickedQuantity(
                                  picked,
                                  sku.skuId,
                                  sku.quantity - 1
                                )
                              )
                            }
                          >
                            -
                          </button>
                          <b className="min-w-6 text-center">{sku.quantity}</b>
                          <button
                            type="button"
                            className={SMALL_BUTTON}
                            aria-label={`${sku.skuName} 수량 늘리기`}
                            onClick={() =>
                              setPicked(
                                setPickedQuantity(
                                  picked,
                                  sku.skuId,
                                  sku.quantity + 1
                                )
                              )
                            }
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className={SMALL_BUTTON}
                            aria-label={`${sku.skuName} 빼기`}
                            onClick={() =>
                              setPicked(removePicked(picked, sku.skuId))
                            }
                          >
                            빼기
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              className="border border-[#e5b3b3] bg-[#fff5f5] px-2.5 py-2 text-[#c00]"
            >
              <p>{error.message}</p>
              {error.links.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-3">
                  {error.links.map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      className="underline"
                    >
                      {link.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-1.5 border-t border-[#ddd] px-[18px] py-3">
          <span className={cn(MUTED, 'mr-auto')}>{hint}</span>
          <button
            type="button"
            className={cn(SMALL_BUTTON, 'h-8 px-3.5')}
            onClick={close}
            disabled={saving}
          >
            취소
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            onClick={save}
            disabled={!canSave || saving}
          >
            {error?.retry ? '다시 시도' : '저장'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
