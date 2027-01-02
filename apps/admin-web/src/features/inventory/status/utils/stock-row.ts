import type { StockSummaryGroupSkuDto } from '@/lib/types/dto/inventory';

const KST_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });

export const numberText = (value: number) => value.toLocaleString('ko-KR');

export function dayText(value: string): string {
  const parsed = new Date(value);

  return Number.isNaN(parsed.getTime()) ? '-' : KST_DAY.format(parsed);
}

export function incomingText(
  sku: Pick<
    StockSummaryGroupSkuDto,
    'incomingDate' | 'incomingApproximate' | 'incomingQuantity'
  >
): string | null {
  const quantity =
    sku.incomingQuantity > 0 ? ` · ${numberText(sku.incomingQuantity)}개` : '';

  if (sku.incomingDate) {
    const about = sku.incomingApproximate ? '약 ' : '';

    return `입고예정 ${about}${sku.incomingDate}${quantity}`;
  }

  return quantity ? `입고예정 날짜 미정${quantity}` : null;
}

export function stockAmount(
  sku: Pick<StockSummaryGroupSkuDto, 'onHandQuantity' | 'unitCost'>
): number | null {
  return sku.unitCost === null ? null : sku.onHandQuantity * sku.unitCost;
}
