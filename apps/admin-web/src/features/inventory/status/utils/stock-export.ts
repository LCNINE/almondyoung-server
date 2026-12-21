import * as XLSX from 'xlsx';
import type {
  StockSummaryByGroupQuery,
  StockSummaryByGroupResponseDto,
  StockSummaryGroupDto,
} from '@/lib/types/dto/inventory';
import type { StockTarget } from './selection';
import { dayText, stockAmount } from './stock-row';

const EXPORT_LIMIT = 100;

type SheetRow = Record<string, string | number | null>;

export async function fetchAllStockGroups(
  query: StockSummaryByGroupQuery,
  fetchPage: (
    query: StockSummaryByGroupQuery
  ) => Promise<StockSummaryByGroupResponseDto>,
  onProgress: (percent: number) => void,
  shouldStop: () => boolean = () => false
): Promise<{ groups: StockSummaryGroupDto[]; showCost: boolean }> {
  const seen = new Set<string>();
  const groups: StockSummaryGroupDto[] = [];
  let showCost = true;
  let pages = 1;

  for (let page = 1; page <= pages; page += 1) {
    if (shouldStop()) throw new Error('다운로드를 멈췄어요');

    const response = await fetchPage({ ...query, page, limit: EXPORT_LIMIT });

    if (shouldStop()) throw new Error('다운로드를 멈췄어요');

    pages = Math.ceil(response.total / EXPORT_LIMIT);
    showCost = showCost && response.summary.totalCostAmount !== null;

    for (const item of response.data) {
      const skus = item.skus.filter((sku) => {
        const id = `${sku.skuId}:${sku.warehouseId}`;

        if (seen.has(id)) return false;

        seen.add(id);

        return true;
      });

      if (skus.length) groups.push({ ...item, skus });
    }

    onProgress(Math.round((page / Math.max(pages, 1)) * 100));
  }

  return { groups, showCost };
}

export function stockSheetRows(
  targets: StockTarget[],
  showCost: boolean
): SheetRow[] {
  return targets.map(({ group, sku }) => {
    const amount = stockAmount(sku);

    return {
      상품코드: group.groupCode,
      상품명: group.groupName,
      옵션코드: sku.skuCode,
      옵션명: sku.skuName,
      바코드: sku.barcodes.join(', '),
      공급처: group.supplierName,
      등록일자: dayText(group.registeredAt),
      창고: sku.warehouseName,
      위치: sku.shelfPosition,
      재고: sku.onHandQuantity,
      미발송: sku.unshippedQuantity,
      부족: sku.shortageQuantity,
      안정재고: sku.safetyStock,
      판매단가: sku.unitPrice,
      ...(showCost ? { 원가: sku.unitCost, 재고금액: amount } : {}),
      입고예정일: sku.incomingDate,
      입고예정수량: sku.incomingQuantity,
    };
  });
}

export function buildStockWorkbook(rows: SheetRow[]): XLSX.WorkBook {
  const sheet = XLSX.utils.json_to_sheet(rows);
  const book = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(book, sheet, '재고현황');

  return book;
}

export function saveStockWorkbook(rows: SheetRow[], date: string): void {
  XLSX.writeFile(buildStockWorkbook(rows), `재고현황_${date}.xlsx`);
}
