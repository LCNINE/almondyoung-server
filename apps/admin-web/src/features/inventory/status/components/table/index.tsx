import { HEAD_CELL } from '@/components/common/merged-data-table';
import { Skeleton } from '@/components/ui/skeleton';
import type { StockSummaryGroupDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { GroupRows, PickBox, type StockRowsProps } from './group-rows';

export type { StockRowActions } from './group-rows';

const COLUMNS: { label: string; width?: string; cost?: boolean }[] = [
  { label: '이미지', width: 'w-[72px]' },
  { label: '상품', width: 'w-[200px]' },
  { label: '옵션' },
  { label: '위치', width: 'w-[84px]' },
  { label: '재고', width: 'w-[72px]' },
  { label: '안정재고', width: 'w-[72px]' },
  { label: '판매단가', width: 'w-[82px]' },
  { label: '원가', width: 'w-[76px]', cost: true },
  { label: '재고금액', width: 'w-[96px]', cost: true },
  { label: '기능', width: 'w-[122px]' },
];

const EMPTY_CELL =
  'border-x border-b border-[#cecece] px-2 py-[50px] text-center';

export function StockTable({
  groups,
  loading = false,
  ...rows
}: StockRowsProps & {
  groups: StockSummaryGroupDto[];
  loading?: boolean;
}) {
  const columns = COLUMNS.filter((column) => rows.showCost || !column.cost);
  const span = columns.length + 1;

  return (
    <div className="max-[1440px]:overflow-x-auto">
      <table className="w-full min-w-[1100px] table-fixed border-separate border-spacing-0 text-[13px] leading-[1.45] text-[#222]">
        <thead>
          <tr>
            <th className={cn(HEAD_CELL, 'w-[34px] border-l')}>
              <PickBox
                label="모두 선택"
                skuIds={groups.flatMap((group) =>
                  group.skus.map((sku) => sku.skuId)
                )}
                picked={rows.picked}
                onPick={rows.onPick}
                disabled={rows.locked || groups.length === 0}
              />
            </th>
            {columns.map((column) => (
              <th key={column.label} className={cn(HEAD_CELL, column.width)}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>

        {loading && (
          <tbody>
            {Array.from({ length: 5 }, (_, index) => (
              <tr key={index}>
                <td
                  colSpan={span}
                  className="border-x border-b border-[#cecece] p-3"
                >
                  <Skeleton className="h-12 w-full" />
                </td>
              </tr>
            ))}
          </tbody>
        )}

        {!loading && groups.length === 0 && (
          <tbody>
            <tr>
              <td colSpan={span} className={EMPTY_CELL}>
                조건에 맞는 상품이 없어요
              </td>
            </tr>
          </tbody>
        )}

        {groups.map((group) => (
          <GroupRows
            key={group.groupId ?? group.skus[0]?.skuId}
            group={group}
            {...rows}
          />
        ))}
      </table>
    </div>
  );
}
