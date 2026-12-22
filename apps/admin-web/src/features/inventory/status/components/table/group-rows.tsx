import { LIST_LINK, LIST_MINI } from '@/components/common/list-styles';
import { BODY_CELL } from '@/components/common/merged-data-table';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  dayText,
  incomingText,
  numberText,
  stockAmount,
} from '../../utils/stock-row';

const PUBLIC_FILE_BASE = (
  process.env.NEXT_PUBLIC_FILE_PUBLIC_URL ?? 'https://file.almondyoung.com'
).replace(/\/$/, '');

const MERGED = cn(BODY_CELL, 'group-hover/box:bg-[#eff7fd]');

export type StockRowActions = {
  adjust: (group: StockSummaryGroupDto) => void;
  history: (
    group: StockSummaryGroupDto,
    sku: StockSummaryGroupSkuDto,
    at?: 'unshipped'
  ) => void;
  io?: (group: StockSummaryGroupDto, mode: 'in' | 'out') => void;
  link?: (group: StockSummaryGroupDto) => void;
  edit?: (group: StockSummaryGroupDto, sku: StockSummaryGroupSkuDto) => void;
  queue?: (group: StockSummaryGroupDto) => void;
};

export type StockRowsProps = {
  picked: ReadonlySet<string>;
  onPick: (skuIds: string[], on: boolean) => void;
  showCost: boolean;
  actions: StockRowActions;
  locked?: boolean;
  denied?: Partial<
    Record<Exclude<keyof StockRowActions, 'io'> | 'in' | 'out', boolean>
  >;
};

const won = (value: number | null) =>
  value === null ? '-' : `${numberText(value)}원`;

export function PickBox({
  label,
  skuIds,
  picked,
  onPick,
  disabled,
}: {
  label: string;
  skuIds: string[];
  picked: ReadonlySet<string>;
  onPick: (skuIds: string[], on: boolean) => void;
  disabled?: boolean;
}) {
  const count = skuIds.filter((id) => picked.has(id)).length;
  const all = count > 0 && count === skuIds.length;

  return (
    <input
      ref={(element) => {
        if (element) element.indeterminate = count > 0 && !all;
      }}
      type="checkbox"
      className="align-middle"
      aria-label={label}
      checked={all}
      disabled={disabled}
      onChange={(e) => onPick(skuIds, e.target.checked)}
    />
  );
}

export function GroupRows({
  group,
  picked,
  onPick,
  showCost,
  actions,
  locked,
  denied,
}: StockRowsProps & { group: StockSummaryGroupDto }) {
  const span = group.skus.length;
  const { io, link, edit, queue } = actions;

  return (
    <tbody className="group/box">
      {group.skus.map((sku, index) => {
        const first = index === 0;
        const incoming = incomingText(sku);
        const cell = cn(
          BODY_CELL,
          sku.belowSafetyStock && 'bg-[#ffe7d4] group-hover/row:bg-[#f0d9c7]'
        );
        const number = cn(cell, 'text-right whitespace-nowrap');

        return (
          <tr
            key={`${sku.skuId}-${sku.warehouseId}`}
            className="group/row bg-white hover:bg-[#f0f0f0]"
          >
            {first && (
              <>
                <td
                  rowSpan={span}
                  className={cn(MERGED, 'border-l text-center')}
                >
                  <PickBox
                    label={`${group.groupName} 선택`}
                    skuIds={group.skus.map((item) => item.skuId)}
                    picked={picked}
                    onPick={onPick}
                    disabled={locked}
                  />
                </td>
                <td rowSpan={span} className={MERGED}>
                  {group.imageFileId && (
                    <img
                      src={`${PUBLIC_FILE_BASE}/files/public/${group.imageFileId}`}
                      alt=""
                      className="mx-auto size-14 border border-[#ccc] object-cover"
                    />
                  )}
                </td>
                <td rowSpan={span} className={cn(MERGED, 'p-2 align-top')}>
                  <ProductName group={group} />
                  <div className="mt-[3px] text-[12px] text-[#555]">
                    <div>상품코드 {group.groupCode ?? '-'}</div>
                    <div>등록일자 {dayText(group.registeredAt)}</div>
                    <div>공급처 {group.supplierName ?? '-'}</div>
                  </div>
                </td>
              </>
            )}

            <td className={cn(cell, 'px-2')}>
              <div className="flex items-center gap-[7px]">
                <PickBox
                  label={`${sku.skuName} 선택`}
                  skuIds={[sku.skuId]}
                  picked={picked}
                  onPick={onPick}
                  disabled={locked}
                />
                <div className="min-w-0">
                  <div>
                    <span>{sku.skuName}</span>{' '}
                    {edit && (
                      <button
                        type="button"
                        className={LIST_LINK}
                        aria-label={`${sku.skuName} 수정`}
                        disabled={locked || denied?.edit}
                        onClick={() => edit(group, sku)}
                      >
                        [수정]
                      </button>
                    )}
                    <button
                      type="button"
                      className={LIST_LINK}
                      aria-label={`${sku.skuName} 내역`}
                      disabled={locked}
                      onClick={() => actions.history(group, sku)}
                    >
                      [내역]
                    </button>
                  </div>
                  {sku.unshippedQuantity > 0 && (
                    <div className="text-[12px] text-[#444]">
                      <button
                        type="button"
                        className={LIST_LINK}
                        aria-label={`${sku.skuName} 미발송 ${numberText(sku.unshippedQuantity)}개 내역 보기`}
                        disabled={locked}
                        onClick={() => actions.history(group, sku, 'unshipped')}
                      >
                        미발송 <b>{numberText(sku.unshippedQuantity)}개</b>
                      </button>
                      {sku.shortageQuantity > 0 &&
                        ` · ${numberText(sku.shortageQuantity)}개 부족`}
                    </div>
                  )}
                  {incoming && (
                    <div className="text-[12px] text-[#6b2fa0]">{incoming}</div>
                  )}
                </div>
              </div>
            </td>
            <td className={cn(cell, 'text-center')}>
              {sku.shelfPosition ?? '-'}
            </td>
            <td className={cn(number, 'font-bold')}>
              {numberText(sku.onHandQuantity)}
            </td>
            <td className={number}>
              {sku.safetyStock === null ? '-' : numberText(sku.safetyStock)}
            </td>
            <td className={number}>{won(sku.unitPrice)}</td>
            {showCost && (
              <>
                <td className={number}>{won(sku.unitCost)}</td>
                <td className={number}>{won(stockAmount(sku))}</td>
              </>
            )}

            {first && (
              <td rowSpan={span} className={cn(MERGED, 'p-1.5')}>
                <div className="grid grid-cols-3 gap-[3px]">
                  <button
                    type="button"
                    className={LIST_MINI}
                    aria-label={`${group.groupName} 조정`}
                    disabled={locked || denied?.adjust}
                    onClick={() => actions.adjust(group)}
                  >
                    조정
                  </button>
                  {io && (
                    <>
                      <button
                        type="button"
                        className={LIST_MINI}
                        aria-label={`${group.groupName} 입고`}
                        disabled={locked || denied?.in}
                        onClick={() => io(group, 'in')}
                      >
                        입고
                      </button>
                      <button
                        type="button"
                        className={LIST_MINI}
                        aria-label={`${group.groupName} 출고`}
                        disabled={locked || denied?.out}
                        onClick={() => io(group, 'out')}
                      >
                        출고
                      </button>
                    </>
                  )}
                  {link && (
                    <button
                      type="button"
                      className={cn(LIST_MINI, 'col-span-3')}
                      aria-label={`${group.groupName} 재고연동`}
                      disabled={locked || denied?.link}
                      onClick={() => link(group)}
                    >
                      재고연동
                    </button>
                  )}
                  {queue && (
                    <button
                      type="button"
                      className={cn(LIST_MINI, 'col-span-3')}
                      aria-label={`${group.groupName} 인쇄대기에 추가`}
                      disabled={locked || denied?.queue}
                      onClick={() => queue(group)}
                    >
                      인쇄대기에 추가
                    </button>
                  )}
                </div>
              </td>
            )}
          </tr>
        );
      })}
    </tbody>
  );
}

function ProductName({ group }: { group: StockSummaryGroupDto }) {
  if (!group.masterId) return <b>{group.groupName}</b>;

  return (
    <a
      href={`/mall/products-list/${group.masterId}`}
      target="_blank"
      rel="noopener noreferrer"
      className="font-bold hover:underline"
    >
      {group.groupName}
    </a>
  );
}
