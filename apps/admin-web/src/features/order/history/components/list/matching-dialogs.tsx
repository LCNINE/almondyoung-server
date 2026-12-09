'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowDown, Search, Trash2 } from 'lucide-react';
import {
  compositionErrorView,
  type CompositionErrorView,
  type LineCompositionTarget,
} from '@/features/order/line-composition/line-composition-view';
import {
  addPicked,
  pickedFromComposition,
  removePicked,
  setPickedQuantity,
  toCompositionItems,
  type PickedSku,
} from '@/features/order/line-composition/picked-skus';
import { useSaveSkuComposition } from '@/features/order/matching/lib/use-save-sku-composition';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { useSkuSearch } from '@/lib/services/inventory';
import { useAssignLineComposition } from '@/lib/services/orders/line-composition';
import type { OrderLineDto } from '@/lib/types/dto/matching';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_DANGER,
  LIST_SMALL_PRIMARY,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog, Notice, NoticeLine, SectionTitle } from './list-dialog';

const PAGE = 10;

function ArrowDivider() {
  return (
    <div className="my-4 flex justify-center">
      <span className="grid size-12 place-items-center rounded-full bg-[#333] text-white">
        <ArrowDown className="size-8" strokeWidth={4} />
      </span>
    </div>
  );
}

function PickedTable({
  value,
  readOnly = false,
  onChange,
}: {
  value: PickedSku[];
  readOnly?: boolean;
  onChange: (next: PickedSku[]) => void;
}) {
  return (
    <table className={LIST_TABLE}>
      <thead>
        <tr>
          <th>재고상품명</th>
          <th className="w-[180px]">출고수량</th>
          {!readOnly && <th className="w-[100px]">삭제</th>}
        </tr>
      </thead>
      <tbody>
        {value.map((sku) => (
          <tr key={sku.skuId}>
            <td className="text-center font-bold text-[#025497]">
              {sku.skuName}
            </td>
            <td className="text-center">
              주문수량 x{' '}
              {readOnly ? (
                sku.quantity
              ) : (
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label={`${sku.skuName} 판매 1개당 수량`}
                  className={`${LIST_INPUT} w-14 px-1 text-center`}
                  value={sku.quantity}
                  onChange={(e) =>
                    onChange(
                      setPickedQuantity(
                        value,
                        sku.skuId,
                        Number(e.target.value)
                      )
                    )
                  }
                />
              )}
            </td>
            {!readOnly && (
              <td className="text-center">
                <button
                  type="button"
                  className={LIST_SMALL_DANGER}
                  onClick={() => onChange(removePicked(value, sku.skuId))}
                >
                  <Trash2 className="size-3" />
                  삭제
                </button>
              </td>
            )}
          </tr>
        ))}
        {value.length === 0 && (
          <tr>
            <td colSpan={readOnly ? 2 : 3} className="py-3 text-center">
              매칭된 재고상품 없음
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

function StockSearch({
  productName,
  picked,
  onPick,
  actions,
}: {
  productName: string;
  picked: PickedSku[];
  onPick: (next: PickedSku[]) => void;
  actions: React.ReactNode;
}) {
  const [text, setText] = useState(productName);
  const [query, setQuery] = useState(productName);
  const [page, setPage] = useState(1);
  const { data, isFetching, isError, refetch } = useSkuSearch(
    query,
    page,
    PAGE
  );
  const items = data?.items ?? [];
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE));
  const firstPage = Math.max(1, Math.min(page - 4, pages - 9));

  const search = (next: string) => {
    setText(next);
    setQuery(next.trim());
    setPage(1);
  };

  return (
    <>
      <form
        className="mt-6"
        onSubmit={(e) => {
          e.preventDefault();
          search(text);
        }}
      >
        <table className={LIST_FORM_TABLE}>
          <tbody>
            <tr>
              <th>상품명</th>
              <td>
                <div className="flex flex-wrap items-center gap-1">
                  <input
                    autoFocus
                    aria-label="재고 상품 검색어"
                    onFocus={(e) => e.target.select()}
                    className={`${LIST_INPUT} w-[320px]`}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  <button type="submit" className={LIST_SMALL_PRIMARY}>
                    <Search className="size-3" />
                    찾기
                  </button>
                  <button
                    type="button"
                    className={LIST_SMALL}
                    onClick={() => search(productName)}
                  >
                    주문상품명으로 검색
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </form>

      <div className="my-4 flex justify-center gap-1">{actions}</div>

      <div className="min-h-[180px] border border-[#b5b5b5] p-4">
        <table className={LIST_TABLE}>
          <thead>
            <tr>
              <th className="w-[70px]">기능</th>
              <th>상품명 / 코드</th>
              <th className="w-[130px]">공급처</th>
              <th className="w-[90px]">현재고</th>
            </tr>
          </thead>
          <tbody>
            {items.map((sku) => {
              const registered = picked.some((p) => p.skuId === sku.id);

              return (
                <tr key={sku.id}>
                  <td className="text-center">
                    <button
                      type="button"
                      className={LIST_SMALL_PRIMARY}
                      disabled={registered}
                      onClick={() => {
                        const result = addPicked(picked, sku);

                        if (result.ok) {
                          onPick(result.list);
                        }
                      }}
                    >
                      {registered ? '등록됨' : '등록'}
                    </button>
                  </td>
                  <td className="text-center">
                    <span className="font-bold text-[#025497]">{sku.name}</span>
                    <span className="block text-[#1d7a1d]">{sku.code}</span>
                  </td>
                  <td className="text-center">
                    {sku.suppliers[0]?.name ?? '-'}
                  </td>
                  <td className="text-right">
                    {sku.currentStock == null
                      ? '-'
                      : `${sku.currentStock.toLocaleString()} 개`}
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center">
                  {isError ? (
                    <span role="alert">
                      재고상품을 불러오지 못했습니다.{' '}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void refetch()}
                      >
                        다시 시도
                      </button>
                    </span>
                  ) : isFetching ? (
                    '찾는 중'
                  ) : query ? (
                    '검색 결과 없음'
                  ) : (
                    '검색어를 입력해 주세요.'
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {pages > 1 && (
          <div className="mt-4 flex justify-center gap-1">
            {Array.from(
              { length: Math.min(10, pages) },
              (_, i) => firstPage + i
            ).map((n) => (
              <button
                key={n}
                type="button"
                aria-current={n === page ? 'page' : undefined}
                className={n === page ? LIST_SMALL_PRIMARY : LIST_SMALL}
                onClick={() => setPage(n)}
              >
                {n}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** 매칭설정. 이 판매상품의 상품매칭을 바꾼다 */
export function MatchingKeywordDialog({
  line,
  onSaved,
  onOther,
  onClose,
}: {
  line: OrderLineDto;
  onSaved: () => void;
  /** 새 재고 만들기·비매칭은 매칭 화면의 창에서 한다 */
  onOther: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<PickedSku[]>(() =>
    line.matchedSkus.map(({ skuId, skuName, quantity }) => ({
      skuId,
      skuName,
      quantity,
    }))
  );
  const composition = useSaveSkuComposition();
  const matchingId = line.matchingId;

  const save = async () => {
    if (!matchingId) {
      return;
    }

    try {
      await composition.save(
        { ...line, matchingId },
        picked.map(({ skuId, quantity }) => ({ skuId, quantity }))
      );
      toast.success('상품매칭을 저장했습니다.');
      onSaved();
      onClose();
    } catch (error) {
      toast.error(
        getServerDenyMessage(error, '상품매칭을 저장하지 못했습니다.')
      );
    }
  };

  return (
    <ListDialog
      title="상품 매칭 키워드 설정"
      locked={composition.isPending}
      onClose={onClose}
    >
      <Notice tone="danger" title="상품 매칭 키워드 주의사항">
        <NoticeLine>
          상품매칭은 주문상품을 등록된 재고상품과 연결하는 작업입니다.
        </NoticeLine>
        <NoticeLine>
          <b className="underline">
            잘못된 매칭은 오배송으로 이어집니다. 반드시 확인해 주세요.
          </b>
        </NoticeLine>
        <NoticeLine>
          저장하면 <b className="underline">같은 판매상품의 모든 새 주문</b>에
          적용됩니다.
        </NoticeLine>
        <NoticeLine>
          이미 출고를 만든 주문은 저장 뒤 적용 여부를 따로 묻습니다.
        </NoticeLine>
      </Notice>

      {!matchingId && (
        <p role="alert" className="my-3 font-bold text-[#c20000]">
          이 상품의 매칭 정보를 찾지 못해 저장할 수 없습니다.
        </p>
      )}

      <SectionTitle
        right={
          <button type="button" className={LIST_SMALL} onClick={onOther}>
            새 재고 만들기 · 비매칭
          </button>
        }
      >
        상품매칭 설정 내역
      </SectionTitle>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>주문상품명</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="text-center font-bold">{line.productName}</td>
          </tr>
        </tbody>
      </table>
      <ArrowDivider />
      <PickedTable value={picked} onChange={setPicked} />
      <StockSearch
        productName={line.productName}
        picked={picked}
        onPick={setPicked}
        actions={
          <>
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              disabled={
                !matchingId || picked.length === 0 || composition.isPending
              }
              onClick={() => void save()}
            >
              {composition.isPending ? '저장 중' : '등록 후 키워드 저장'}
            </button>
            <button
              type="button"
              className={LIST_BUTTON}
              disabled={composition.isPending}
              onClick={onClose}
            >
              닫기
            </button>
          </>
        }
      />
    </ListDialog>
  );
}

/** 재고매칭수정. 이 주문 줄의 재고 구성만 바꾼다 */
export function StockMatchingDialog({
  target,
  optionText,
  onSaved,
  onClose,
}: {
  target: LineCompositionTarget;
  optionText: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<PickedSku[]>(() =>
    pickedFromComposition(target.composition)
  );
  const [editing, setEditing] = useState(target.composition.length === 0);
  const [error, setError] = useState<CompositionErrorView | null>(null);
  const assign = useAssignLineComposition();

  const save = async () => {
    setError(null);

    try {
      await assign.mutateAsync({
        salesOrderId: target.salesOrderId,
        salesOrderLineId: target.salesOrderLineId,
        body: { items: toCompositionItems(picked) },
      });
      toast.success('이 주문의 구성을 저장했습니다.');
      onSaved();
      onClose();
    } catch (e) {
      setError(compositionErrorView(e, {}));
    }
  };

  return (
    <ListDialog
      title="이 주문의 재고 바꾸기"
      locked={assign.isPending}
      onClose={onClose}
    >
      <Notice tone="danger" title="주의사항">
        <NoticeLine>
          출고할 때 <b>매칭되어 있는 재고의 수량만큼 출고처리</b>가 됩니다.
        </NoticeLine>
        <NoticeLine>
          매칭이 올바르지 않으면 출고가 잘못됩니다. 신중하게 확인해 주세요.
        </NoticeLine>
        <NoticeLine>
          <b className="underline">이 주문에만 적용</b>됩니다. 다음 주문까지
          바꾸려면 매칭설정을 사용해 주세요.
        </NoticeLine>
        <NoticeLine>이미 발송된 주문은 바꿀 수 없습니다.</NoticeLine>
      </Notice>

      <SectionTitle>이 주문에서 나갈 재고</SectionTitle>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>주문상품명</th>
            <th>주문옵션</th>
            <th className="w-[180px]">주문수량</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="text-center font-bold text-[#025497]">
              {target.productName}
            </td>
            <td className="text-center">{optionText}</td>
            <td className="text-center font-bold">{target.quantity} 개</td>
          </tr>
        </tbody>
      </table>
      <ArrowDivider />
      <PickedTable value={picked} readOnly={!editing} onChange={setPicked} />

      {error && (
        <div role="alert" className="mt-3 text-[#c20000]">
          <p>{error.message}</p>
          <p className="flex gap-3">
            {error.links.map((link) => (
              <Link key={link.href} href={link.href} className="underline">
                {link.label}
              </Link>
            ))}
          </p>
        </div>
      )}

      {editing ? (
        <StockSearch
          productName={target.productName}
          picked={picked}
          onPick={setPicked}
          actions={
            <>
              <button
                type="button"
                className={LIST_BUTTON_PRIMARY}
                disabled={picked.length === 0 || assign.isPending}
                onClick={() => void save()}
              >
                {assign.isPending
                  ? '저장 중'
                  : error?.retry
                    ? '다시 시도'
                    : '저장'}
              </button>
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={assign.isPending}
                onClick={onClose}
              >
                닫기
              </button>
            </>
          }
        />
      ) : (
        <>
          <p className="mt-4">
            * 이미 매칭되어 있는 재고가 있습니다.{' '}
            <b className="text-[#c20000]">수정하시겠습니까?</b>
          </p>
          <div className="my-5 flex justify-center gap-1">
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              onClick={() => setEditing(true)}
            >
              예, 수정하겠습니다.
            </button>
            <button type="button" className={LIST_BUTTON} onClick={onClose}>
              아니요, 하지 않겠습니다.
            </button>
          </div>
        </>
      )}
    </ListDialog>
  );
}
