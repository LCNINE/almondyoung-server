import type { ChannelVariantRowDto } from '@/lib/types/dto/products';

export function exportRows(items: ChannelVariantRowDto[]) {
  return items.map((row) => ({
    상품명: row.productName,
    옵션: row.optionName ?? '',
    SKU: row.variantCode ?? '',
    '채널 상품 ID': row.listing?.channelItemId ?? '연결 안 됨',
    '채널 상품명': row.listing?.channelItemName ?? '',
    '채널 옵션명': row.listing?.channelOptionName ?? '',
    '우리 판매가': row.basePrice ?? '',
    '채널 판매가': row.listing?.channelPrice ?? '',
    재고: row.sellableQuantity ?? '',
    상태: row.listing ? (row.listing.isActive ? '노출 중' : '노출 중지') : '',
    'Variant ID': row.variantId,
  }));
}

export async function downloadXlsx(
  items: ChannelVariantRowDto[],
  channelName: string
) {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.json_to_sheet(exportRows(items)),
    '채널 리스팅'
  );
  XLSX.writeFile(book, `채널리스팅_${channelName}.xlsx`);
}
