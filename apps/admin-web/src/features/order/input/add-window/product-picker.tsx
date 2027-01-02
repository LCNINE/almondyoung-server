'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';
import { ProductThumbnailCell } from '@/components/table/table-cells/product-thumbnail-cell';
import {
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_DANGER,
  LIST_SMALL_PRIMARY,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { useMastersSummary } from '@/lib/services/products';
import type { MasterSummaryDto } from '@/lib/types/dto/products';
import { cn } from '@/lib/utils/ui';
import type { AddItemPick } from './items';
import {
  SEARCH_LIMIT,
  useAllOptions,
  type OptionChoice,
} from './use-all-options';

const won = (price: number | null) =>
  price === null ? '가격 없음' : price.toLocaleString();

export type RecommendedPick = AddItemPick & {
  thumbnail: string | null;
  reason: string;
};

/** 상품검색(하나)과 복수상품선택(여러 개) */
export function ProductPicker({
  multi,
  initialKeyword,
  recommended,
  linkedVariantIds = [],
  onPick,
  onClose,
}: {
  multi: boolean;
  initialKeyword: string;
  recommended?: { heading: string; items: RecommendedPick[] };
  linkedVariantIds?: string[];
  onPick: (picks: AddItemPick[]) => void;
  onClose: () => void;
}) {
  const [input, setInput] = useState(initialKeyword);
  const [keyword, setKeyword] = useState(initialKeyword.trim());
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState<AddItemPick[]>([]);
  const masters = useMastersSummary({
    q: keyword || undefined,
    page,
    limit: SEARCH_LIMIT,
  });
  const list = masters.data?.data ?? [];

  const search = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setOpenId(null);
    setKeyword(input.trim());
  };

  const choose = (pick: AddItemPick) => {
    if (!multi) {
      onPick([pick]);

      return;
    }

    setPicked((prev) =>
      prev.some((p) => p.variantId === pick.variantId)
        ? prev
        : [...prev, { ...pick, quantity: 1 }]
    );
  };

  return (
    <ListDialog
      title={multi ? '복수상품선택' : '상품검색'}
      className="sm:max-w-[630px]"
      onClose={onClose}
    >
      {multi && (
        <div className="mb-3">
          <div className="h-[110px] overflow-auto border-b border-[#dbdbdb]">
            <table className={LIST_TABLE}>
              <thead>
                <tr>
                  <th>상품명</th>
                  <th>상품옵션</th>
                  <th className="w-[80px]">수량</th>
                  <th className="w-[60px]">삭제</th>
                </tr>
              </thead>
              <tbody>
                {picked.map((p) => (
                  <tr key={p.variantId}>
                    <td>{p.name}</td>
                    <td>{p.optionText || '단일상품'}</td>
                    <td>
                      <input
                        aria-label={`${p.name} 수량`}
                        inputMode="numeric"
                        className={cn(LIST_INPUT, 'w-full text-right')}
                        value={p.quantity || ''}
                        onChange={(e) =>
                          setPicked((prev) =>
                            prev.map((o) =>
                              o.variantId === p.variantId
                                ? {
                                    ...o,
                                    quantity: Number(
                                      e.target.value.replace(/\D/g, '')
                                    ),
                                  }
                                : o
                            )
                          )
                        }
                      />
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        className={LIST_SMALL_DANGER}
                        onClick={() =>
                          setPicked((prev) =>
                            prev.filter((o) => o.variantId !== p.variantId)
                          )
                        }
                      >
                        삭제
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="relative mt-2 flex justify-center">
            <span className="absolute left-0 rounded-full bg-[#777] px-2 py-0.5 text-[11px] font-bold text-white">
              {picked.length}개 선택
            </span>
            <button
              type="button"
              className={LIST_SMALL_PRIMARY}
              disabled={picked.length === 0}
              onClick={() =>
                onPick(picked.map((p) => ({ ...p, quantity: p.quantity || 1 })))
              }
            >
              <Plus className="size-3" />
              상품선택완료
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={search}
        className="flex items-center border-y border-[#dbdbdb]"
      >
        <span className="w-[120px] shrink-0 border-r border-[#dbdbdb] bg-[#f8f8f8] px-5 py-2">
          상품명
        </span>
        <div className="flex items-center gap-1 px-5">
          <input
            aria-label="상품명"
            autoFocus
            className={cn(LIST_INPUT, 'w-[200px]')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className={LIST_SMALL_PRIMARY}>
            <Search className="size-3" />
            검색
          </button>
        </div>
      </form>

      <div className="mt-3 space-y-3 border-t-2 border-t-[#066d9b] pt-3">
        {!keyword && recommended && recommended.items.length > 0 && (
          <RecommendedTable
            heading={recommended.heading}
            items={recommended.items}
            picked={picked}
            linkedVariantIds={linkedVariantIds}
            onChoose={choose}
          />
        )}
        {masters.isError ? (
          <p role="alert" className="py-6 text-center text-[#c20000]">
            상품을 불러오지 못했습니다.{' '}
            <button
              type="button"
              className="underline"
              onClick={() => void masters.refetch()}
            >
              다시 시도
            </button>
          </p>
        ) : masters.isPending ? (
          <p className="py-6 text-center">상품을 불러오는 중입니다.</p>
        ) : list.length === 0 ? (
          <p className="py-6 text-center">검색된 상품이 없습니다.</p>
        ) : (
          list.map((m) => (
            <MasterCard
              key={m.masterId}
              master={m}
              open={openId === m.masterId}
              picked={picked}
              onToggle={() =>
                setOpenId((id) => (id === m.masterId ? null : m.masterId))
              }
              onChoose={(o) =>
                choose({
                  variantId: o.variantId,
                  masterId: m.masterId,
                  name: m.name,
                  optionText: o.name,
                  price: o.price,
                })
              }
            />
          ))
        )}
        {(page > 1 || list.length === SEARCH_LIMIT) && (
          <div className="flex justify-center gap-1">
            <button
              type="button"
              className={LIST_SMALL}
              disabled={page === 1}
              onClick={() => setPage((p) => p - 1)}
            >
              이전
            </button>
            <button
              type="button"
              className={LIST_SMALL}
              disabled={list.length < SEARCH_LIMIT}
              onClick={() => setPage((p) => p + 1)}
            >
              다음
            </button>
          </div>
        )}
      </div>
    </ListDialog>
  );
}

function RecommendedTable({
  heading,
  items,
  picked,
  linkedVariantIds,
  onChoose,
}: {
  heading: string;
  items: RecommendedPick[];
  picked: AddItemPick[];
  linkedVariantIds: string[];
  onChoose: (pick: AddItemPick) => void;
}) {
  return (
    <section aria-label={heading}>
      <p className="mb-1 text-[#666]">{heading}</p>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th className="w-[70px]">사진</th>
            <th>상품명</th>
            <th className="w-[100px]">추천 이유</th>
            <th className="w-[80px]">판매가</th>
            <th className="w-[80px]">옵션선택</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const linked = linkedVariantIds.includes(item.variantId);
            const chosen = picked.some((p) => p.variantId === item.variantId);

            return (
              <tr key={item.variantId}>
                <td>
                  <ProductThumbnailCell thumbnail={item.thumbnail} />
                </td>
                <td>
                  <b>{item.name}</b>
                  <span className="block text-[#666]">
                    {item.optionText || '단일상품'}
                  </span>
                </td>
                <td className="text-center">{item.reason}</td>
                <td className="text-center">{won(item.price)}</td>
                <td className="text-center">
                  {linked ? (
                    <span className="text-[#666]">이미 연결됨</span>
                  ) : chosen ? (
                    <span className="text-[#666]">선택됨</span>
                  ) : (
                    <button
                      type="button"
                      className={LIST_SMALL_PRIMARY}
                      aria-label={`${item.name} 선택하기`}
                      onClick={() =>
                        onChoose({
                          variantId: item.variantId,
                          masterId: item.masterId,
                          name: item.name,
                          optionText: item.optionText,
                          price: item.price,
                        })
                      }
                    >
                      선택하기
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function MasterCard({
  master: m,
  open,
  picked,
  onToggle,
  onChoose,
}: {
  master: MasterSummaryDto;
  open: boolean;
  picked: AddItemPick[];
  onToggle: () => void;
  onChoose: (option: OptionChoice) => void;
}) {
  const previews: OptionChoice[] = m.variantPreviews.map((v) => ({
    variantId: v.variantId,
    name: v.name,
    price: v.basePrice,
    status: v.status,
  }));

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          'flex w-full items-center gap-5 border border-[#dbdbdb] p-1.5 text-left hover:bg-[#f0f0f0]',
          open && 'bg-[#f0f0f0]'
        )}
        onClick={onToggle}
      >
        <span className="shrink-0">
          <ProductThumbnailCell thumbnail={m.thumbnail} />
        </span>
        <span>
          <b>{m.name}</b>
          <span className="block text-[#666]">
            품번코드 : {m.productCode ?? '-'}
          </span>
          <span className="block text-[#666]">옵션 {m.variantCount}개</span>
        </span>
      </button>
      {open &&
        (m.variantCount > previews.length ? (
          <AllOptionTable
            master={m}
            previews={previews}
            picked={picked}
            onChoose={onChoose}
          />
        ) : (
          <OptionTable options={previews} picked={picked} onChoose={onChoose} />
        ))}
    </div>
  );
}

function AllOptionTable({
  master,
  previews,
  picked,
  onChoose,
}: {
  master: MasterSummaryDto;
  previews: OptionChoice[];
  picked: AddItemPick[];
  onChoose: (option: OptionChoice) => void;
}) {
  const all = useAllOptions({
    masterId: master.masterId,
    variantCount: master.variantCount,
    previews,
  });

  if (all.variants.isError || (all.needsLabels && all.labels.isError)) {
    return <p role="alert">옵션을 불러오지 못했습니다.</p>;
  }

  if (all.variants.isPending || (all.needsLabels && all.labels.isPending)) {
    return <p className="py-2">옵션을 불러오는 중입니다.</p>;
  }

  return (
    <>
      <OptionTable options={all.options} picked={picked} onChoose={onChoose} />
      {all.total > all.options.length && (
        <div className="mt-1 flex items-center gap-1">
          <button
            type="button"
            className={LIST_SMALL}
            disabled={all.page === 1}
            onClick={() => all.setPage((p) => p - 1)}
          >
            이전 옵션
          </button>
          {all.from}-{all.to} / {all.total}
          <button
            type="button"
            className={LIST_SMALL}
            disabled={all.to >= all.total}
            onClick={() => all.setPage((p) => p + 1)}
          >
            다음 옵션
          </button>
        </div>
      )}
    </>
  );
}

function OptionTable({
  options,
  picked,
  onChoose,
}: {
  options: OptionChoice[];
  picked: AddItemPick[];
  onChoose: (option: OptionChoice) => void;
}): ReactNode {
  return (
    <table className={cn(LIST_TABLE, 'mt-2')}>
      <thead>
        <tr>
          <th>옵션내용</th>
          <th className="w-[100px]">판매가</th>
          <th className="w-[100px]">옵션선택</th>
        </tr>
      </thead>
      <tbody>
        {options.map((o) => {
          const chosen = picked.some((p) => p.variantId === o.variantId);

          return (
            <tr key={o.variantId} className="text-center">
              <td>
                {o.name || '단일상품'}
                {o.status !== 'active' && (
                  <span className="text-[#c20000]"> (판매중지)</span>
                )}
              </td>
              <td>{won(o.price)}</td>
              <td>
                <button
                  type="button"
                  className={LIST_SMALL}
                  disabled={chosen}
                  onClick={() => onChoose(o)}
                >
                  {chosen ? '선택됨' : '선택하기'}
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
