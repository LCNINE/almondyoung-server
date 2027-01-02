import {
  useMutation,
  useQuery,
  useQueryClient,
  type NetworkMode,
  type QueryClient,
} from '@tanstack/react-query';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import type { ShelfSku } from './shelves';

export type LabelQueueSort = 'created' | 'name' | 'supplier';

/** 정해진 선반과 들어간 곳은 창고를 주고 읽었을 때만 온다. */
export interface LabelQueueLine extends ShelfSku {
  id: string;
  skuCode: string;
  barcode: string | null;
  productName: string;
  optionName: string;
  supplierName: string | null;
  received: boolean;
  copies: number;
  deleted: boolean;
  createdAt: string;
  landed?: { code: string | null; pending: boolean } | null;
}

/** 인쇄대기 창이 보낸 입고나 적치 창이 보낸 묶음 하나. sent 인 동안은 그 상품의 선반과 재고를 믿을 수 없다. */
export interface QueueReceipt {
  key: string;
  state: 'sent' | 'received' | 'rejected';
  /** 앱을 다시 켜기 전에 보낸 적치는 창고와 상품을, 인쇄대기 입고는 상품을 몰라 null 이고, 모두에 걸린 것으로 본다 */
  warehouseId: string | null;
  skuIds: string[] | null;
  /** 정해진 선반을 바꾼 것. 인쇄대기 목록을 저절로 다시 읽지 않아 창이 직접 읽어야 한다 */
  isShelfChange?: true;
  /** 이 화면의 적치로 선반에 넣은 것 */
  isPutaway?: true;
}

export const isReceiptOf = (r: QueueReceipt, at: string, skuId: string) =>
  (r.warehouseId ?? at) === at && (r.skuIds?.includes(skuId) ?? true);

export const QUEUE_SENT =
  '앞서 한 인쇄대기 입고나 적치의 결과를 아직 몰라 입고하지 않았어요. 결과가 확인되면 다시 눌러 주세요';

export const SHELF_CHANGE_SENT =
  '앞서 한 선반 변경의 결과를 아직 몰라 입고하지 않았어요. 결과가 확인되면 다시 눌러 주세요';

/** 결과를 아직 몰라 그 상품을 입고할 수 없으면 알릴 글 */
export function blockedBySent(
  receipts: QueueReceipt[],
  at: string,
  skuIds: string[]
): string | null {
  const blocking = receipts.find(
    (r) => r.state === 'sent' && skuIds.some((id) => isReceiptOf(r, at, id))
  );

  if (!blocking) return null;

  return blocking.isShelfChange ? SHELF_CHANGE_SENT : QUEUE_SENT;
}

export interface LabelQueueReceiveBody {
  ids: string[];
  warehouseId: string;
  expected: { id: string; copies: number }[];
  shelves?: { id: string; locationId: string; rememberAsUsual?: true }[];
}

const PATH = '/inventory/label-queue';
export const LABEL_QUEUE_RECEIVE_PATH = `${PATH}/receive`;
/** 서버가 한 번에 받는 줄 수 */
const MAX_ITEMS = 500;

/** 서버는 한 항목에 200장까지만 받는다. 넘으면 나눠 싣는다. */
export const copiesInParts = (copies: number) =>
  Array.from({ length: Math.ceil(copies / LABEL_MAX_COPIES) }, (_, i) =>
    Math.min(copies - i * LABEL_MAX_COPIES, LABEL_MAX_COPIES)
  );

interface LabelQueueList {
  lines?: LabelQueueLine[];
}

export const labelQueueKey = (sort: LabelQueueSort, warehouseId = '') => [
  'label-queue',
  sort,
  warehouseId,
];

/** 화면이 다시 그려지기 전이라도 지금 가진 목록을 그대로 읽는다. */
export const readLabelQueue = (
  qc: QueryClient,
  sort: LabelQueueSort,
  warehouseId: string
) => qc.getQueryState<LabelQueueList>(labelQueueKey(sort, warehouseId));

export function useLabelQueue(sort: LabelQueueSort, warehouseId = '') {
  const api = useApiClient();
  const params = new URLSearchParams({
    sort,
    ...(warehouseId && { warehouseId }),
  });

  return useQuery({
    queryKey: labelQueueKey(sort, warehouseId),
    staleTime: 0,
    queryFn: () =>
      api.request<LabelQueueList>({
        path: `${PATH}?${params}`,
      }),
    select: (res) => res.lines ?? [],
  });
}

function useQueueMutation<I, R>(
  send: (input: I) => Promise<R>,
  also: string[] = [],
  networkMode?: NetworkMode
) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: send,
    networkMode,
    onSuccess: () =>
      Promise.all(
        ['label-queue', ...also].map((key) =>
          qc.invalidateQueries({ queryKey: [key] })
        )
      ),
  });
}

export function useAddToLabelQueue() {
  const api = useApiClient();

  return useQueueMutation(
    async (items: { skuId: string; copies: number; received: boolean }[]) => {
      for (let i = 0; i < items.length; i += MAX_ITEMS)
        await api.request<{ added: number }>({
          method: 'POST',
          path: PATH,
          body: { items: items.slice(i, i + MAX_ITEMS) },
        });
    }
  );
}

export function patchQueueCopies(
  api: ApiClient,
  input: { id: string; copies: number }
) {
  return api.request<LabelQueueLine>({
    method: 'PATCH',
    path: `${PATH}/${encodeURIComponent(input.id)}`,
    body: { copies: input.copies },
  });
}

export function useSetQueueCopies() {
  const api = useApiClient();

  return useQueueMutation((input: { id: string; copies: number }) =>
    patchQueueCopies(api, input)
  );
}

export function useDeleteQueueLines() {
  const api = useApiClient();

  return useQueueMutation((body: { ids: string[] } | { all: true }) =>
    api.request<{ deleted: number }>({
      method: 'POST',
      path: `${PATH}/delete`,
      body,
    })
  );
}

export function useConsumeQueue() {
  const api = useApiClient();

  return useQueueMutation((items: { id: string; copies: number }[]) =>
    api.request<{ consumed: number; removed: number }>({
      method: 'POST',
      path: `${PATH}/consume`,
      body: { items },
    })
  );
}

export function useReceiveQueue() {
  const api = useApiClient();

  return useQueueMutation(
    ({
      summary,
      ...input
    }: LabelQueueReceiveBody & {
      idempotencyKey: string;
      summary?: string;
    }) =>
      api.request<{ received: number; lineIds: string[] }>({
        method: 'POST',
        path: LABEL_QUEUE_RECEIVE_PATH,
        body: input,
        idempotencyKey: input.idempotencyKey,
        summary,
      }),
    ['stock-groups', 'sku-warehouse-stock', 'putaway-pending'],
    // 끊겼을 때 조용히 멈춰 있다가 창이 닫힌 뒤 저절로 이어 보내지 않게 한다.
    'always'
  );
}
