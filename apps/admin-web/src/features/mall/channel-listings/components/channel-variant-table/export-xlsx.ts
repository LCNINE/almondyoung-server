import type {
  ChannelVariantListQuery,
  ChannelVariantListResponseDto,
  ChannelVariantRowDto,
} from '@/lib/types/dto/products';

const EXPORT_PAGE = 200;
const MAX_PAGES = 100;

// ponytail: 200건씩 offset 으로 차례로 부른다. 받는 사이 목록이 바뀌면 줄이 겹치거나 빠질 수 있다. 정확한 스냅샷이 필요해지면 서버 내보내기 작업으로 옮긴다.
export async function fetchAllRows(
  query: ChannelVariantListQuery,
  fetchPage: (
    query: ChannelVariantListQuery
  ) => Promise<ChannelVariantListResponseDto>
): Promise<ChannelVariantRowDto[]> {
  const rows: ChannelVariantRowDto[] = [];

  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
    const page = await fetchPage({
      ...query,
      limit: EXPORT_PAGE,
      offset: rows.length,
    });
    rows.push(...page.items);

    if (page.items.length < EXPORT_PAGE || rows.length >= page.total)
      return rows;
  }

  throw new Error(
    `${EXPORT_PAGE * MAX_PAGES}건을 넘어 엑셀로 받을 수 없습니다.`
  );
}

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
