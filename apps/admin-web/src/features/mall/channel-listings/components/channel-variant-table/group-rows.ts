import type { ChannelVariantRowDto } from '@/lib/types/dto/products';

export type GroupedRow = ChannelVariantRowDto & {
  showProductName: boolean;
  isGroupEnd: boolean;
};

export function groupRows(items: ChannelVariantRowDto[]): GroupedRow[] {
  return items.map((item, index) => ({
    ...item,
    showProductName: items[index - 1]?.masterId !== item.masterId,
    isGroupEnd: items[index + 1]?.masterId !== item.masterId,
  }));
}
