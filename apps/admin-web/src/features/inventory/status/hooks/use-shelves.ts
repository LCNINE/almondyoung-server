import { useQuery, useQueryClient } from '@tanstack/react-query';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import {
  inventoryQueryKeys,
  useLocationColumns,
  useLocationRacks,
} from '@/lib/services/inventory';
import type { ShelfDto, UsualShelfDto } from '@/lib/types/dto/inventory';
import { parseShelfCode, shelfText, withParticle } from '../utils/shelf-code';

/** 위치 칸에 적힌 글자와 그 글자로 정해진 선반. */
export type Placed = { text: string; shelf: ShelfDto | null };

/** id 가 null 이면 없는 것이고, id 는 있는데 번호가 비었으면 다 읽지 못한 것이다. */
export const isUsualUnread = ({
  usualShelfId,
  usualShelfCode,
}: UsualShelfDto) =>
  usualShelfId === undefined ||
  (usualShelfId !== null && !usualShelfCode?.trim());

export const usualShelf = (sku: UsualShelfDto): ShelfDto | null =>
  sku.usualShelfId && sku.usualShelfCode
    ? { id: sku.usualShelfId, code: sku.usualShelfCode }
    : null;

/** 건드리지 않은 칸은 정해진 선반 그대로다. */
export function placedOn(
  sku: UsualShelfDto,
  typed: Placed | undefined
): Placed {
  const usual = usualShelf(sku);

  return typed ?? { text: usual?.code ?? '', shelf: usual };
}

/** 고른 선반이 있거나, 정해진 선반이 없어 비워도 되는 칸이면 맞다. */
export const isPlacedRight = (sku: UsualShelfDto, { text, shelf }: Placed) =>
  shelf !== null || (!text.trim() && sku.usualShelfId === null);

export const USUAL_UNREAD = '정해진 선반을 읽지 못해 입고하지 않았어요.';
export const ASK_ADMIN = '관리자에게 문의해 주세요';
export const CHANGED_WHILE_CHECKING =
  '확인하는 사이 내용이 바뀌어 입고하지 않았어요. 다시 눌러 주세요';

export const noShelfText = (name: string) =>
  `${withParticle(name, '을', '를')} 넣을 선반을 골라 주세요`;

export const unknownShelfText = (text: string, canCreate: boolean) =>
  `없는 위치예요 ${parseShelfCode(text) ?? shelfText(text)} · ${canCreate ? '위치 칸에서 고르거나 새로 만들어 주세요' : '관리자에게 요청해 주세요'}`;

const USABLE = { isActive: true, isSystem: false };
const PAGE = 100;

async function findShelfByCode(
  warehouseId: string,
  code: string
): Promise<ShelfDto | null> {
  for (let page = 1; ; page += 1) {
    const { items, total } = await locationsClient.list(warehouseId, {
      ...USABLE,
      search: code,
      limit: PAGE,
      page,
    });
    const found = items.find((item) => item.code === code);

    if (found) return { id: found.id, code: found.code };

    if (items.length === 0 || page * PAGE >= total) return null;
  }
}

/** 적거나 찍은 글자와 정확히 맞는 등록된 선반. 적힌 그대로를 먼저 찾는다. */
async function findShelf(
  warehouseId: string,
  text: string
): Promise<ShelfDto | null> {
  const typed = shelfText(text);
  const parsed = parseShelfCode(typed);
  const asTyped = typed ? await findShelfByCode(warehouseId, typed) : null;

  if (asTyped || !parsed || parsed === typed) return asTyped;

  return findShelfByCode(warehouseId, parsed);
}

const exactShelfQuery = (warehouseId: string, text: string) => ({
  queryKey: inventoryQueryKeys.shelfExact(warehouseId, shelfText(text)),
  queryFn: () => findShelf(warehouseId, text),
  networkMode: 'always' as const,
  retry: false,
  staleTime: 0,
});

/** 같은 글자를 찾는 중이면 그 요청을 함께 기다린다. 칸을 떠날 때와 저장할 때가 겹친다. */
export function useFindShelf() {
  const queryClient = useQueryClient();

  return (warehouseId: string, text: string) =>
    queryClient.fetchQuery(exactShelfQuery(warehouseId, text));
}

export const useExactShelf = (
  warehouseId: string,
  text: string,
  enabled: boolean
) => useQuery({ ...exactShelfQuery(warehouseId, text), enabled });

export function useShelfSearch(warehouseId: string, search: string) {
  const filters = { ...USABLE, search, limit: 20 };

  return useQuery({
    queryKey: inventoryQueryKeys.locations(warehouseId, filters),
    queryFn: () => locationsClient.list(warehouseId, filters),
    enabled: !!warehouseId && !!search,
    staleTime: 0,
  });
}

/** 없는 번호를 만들 수 있는 자리인지. 열은 있어야 하고 랙은 처음이어도 된다. */
export function useShelfPlace(warehouseId: string, code: string | null) {
  const [column, rack] = code?.split('-') ?? [];
  const columns = useLocationColumns(code ? warehouseId : '');
  const hasColumn = code
    ? columns.data?.some((row) => row.columnName === column)
    : undefined;
  const racks = useLocationRacks(hasColumn ? warehouseId : '', column);

  return {
    error: columns.error ?? racks.error,
    hasColumn,
    hasRack: hasColumn
      ? racks.data?.some((row) => row.rackNumber === Number(rack))
      : undefined,
  };
}
