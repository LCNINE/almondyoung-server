'use client';

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
import { isCustomError } from '@/lib/api/customError';
import {
  labelQueueClient,
  type LabelQueueAddItem,
  type LabelQueueLine,
  type LabelQueueReceiveRequest,
  type LabelQueueSort,
} from '@/lib/api/domains/inventory/label-queue.client';
import { inventoryQueryKeys } from '@/lib/services/inventory/query-keys';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

/** 서버가 한 번에 받는 줄 수 */
const MAX_ITEMS = 500;

/** 서버는 한 항목에 200장까지만 받는다. 넘으면 나눠 싣는다. */
export const copiesInParts = (copies: number) =>
  Array.from({ length: Math.ceil(copies / LABEL_MAX_COPIES) }, (_, i) =>
    Math.min(copies - i * LABEL_MAX_COPIES, LABEL_MAX_COPIES)
  );

export const LABEL_QUEUE_KEY = inventoryQueryKeys.labelQueue;

export const labelQueueKey = (sort: LabelQueueSort, warehouseId = '') =>
  [...LABEL_QUEUE_KEY, sort, warehouseId] as const;

/** 먼저 떠난 목록 응답은 버리고 새로 읽는다. */
const refreshQueue = async (qc: QueryClient) => {
  await qc.cancelQueries({ queryKey: LABEL_QUEUE_KEY });
  await qc.invalidateQueries({ queryKey: LABEL_QUEUE_KEY });
};

/** 화면이 다시 그려지기 전이라도 지금 가진 목록을 그대로 읽는다. */
export const readLabelQueue = (
  qc: QueryClient,
  sort: LabelQueueSort,
  warehouseId: string
) => qc.getQueryState<LabelQueueLine[]>(labelQueueKey(sort, warehouseId));

/** 앞서 떠난 읽기는 버리고, 지금 서버에 있는 목록을 읽어 화면에도 보인다. */
export const fetchLabelQueue = async (
  qc: QueryClient,
  sort: LabelQueueSort,
  warehouseId: string
) => {
  await qc.cancelQueries({ queryKey: LABEL_QUEUE_KEY });

  const lines = await labelQueueClient.list(sort, warehouseId || undefined);

  await qc.cancelQueries({ queryKey: LABEL_QUEUE_KEY });
  qc.setQueryData(labelQueueKey(sort, warehouseId), lines);

  return lines;
};

export const useLabelQueue = (
  sort: LabelQueueSort,
  warehouseId = '',
  enabled = true
) =>
  useQuery({
    queryKey: labelQueueKey(sort, warehouseId),
    queryFn: () => labelQueueClient.list(sort, warehouseId || undefined),
    enabled,
    staleTime: 0,
    retry: false,
  });

export const useAddToLabelQueue = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (items: LabelQueueAddItem[]) => {
      for (let i = 0; i < items.length; i += MAX_ITEMS)
        await labelQueueClient.add(items.slice(i, i + MAX_ITEMS));
    },
    onSuccess: () => refreshQueue(qc),
  });
};
useAddToLabelQueue.permission = [
  'inventory.stock.read',
] as const satisfies PermissionRequirement;

export const useSetQueueCopies = () =>
  useMutation({
    mutationFn: ({ id, copies }: { id: string; copies: number }) =>
      labelQueueClient.setCopies(id, copies),
  });
useSetQueueCopies.permission = [
  'inventory.stock.read',
] as const satisfies PermissionRequirement;

export const useDeleteQueueLines = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) =>
      labelQueueClient.remove(body),
    onSettled: () => refreshQueue(qc),
  });
};
useDeleteQueueLines.permission = [
  'inventory.stock.read',
] as const satisfies PermissionRequirement;

export const useConsumeQueue = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: { id: string; copies: number }[]) =>
      labelQueueClient.consume(items),
    onSettled: () => refreshQueue(qc),
  });
};
useConsumeQueue.permission = [
  'inventory.stock.read',
] as const satisfies PermissionRequirement;

const REJECTED_CONFLICT_CODES = [
  'Conflict',
  'CONFLICT',
  'OPERATION_ABANDONED',
  'STOCK_ALLOCATION_BUSY',
  'DEADLOCK_RETRY',
  'INBOUND_ORIGIN_STOCK_PROTECTED',
  'INBOUND_ORIGIN_STOCK_INCONSISTENT',
  'INBOUND_PUTAWAY_DESTINATION_INVALID',
  'STOCK_QUANTITY_CHANGED',
  'LABEL_QUEUE_CHANGED',
];

const errorCode = (response: unknown): string | undefined => {
  if (typeof response !== 'object' || response === null) return undefined;

  const code = Reflect.get(response, 'code') ?? Reflect.get(response, 'error');

  return typeof code === 'string' ? code : undefined;
};

export const queueChanged = (error: unknown) =>
  isCustomError(error) &&
  error.statusCode === 409 &&
  errorCode(error.response) === 'LABEL_QUEUE_CHANGED';

export function rejectedForSure(error: unknown): boolean {
  if (!isCustomError(error)) return false;

  const status = error.statusCode;

  if (status === 403) return true;

  if (status < 400 || status >= 500 || [401, 408, 429].includes(status))
    return false;

  if (status !== 409) return true;

  const code = errorCode(error.response);

  return code !== undefined && REJECTED_CONFLICT_CODES.includes(code);
}

/** 권한이 없다는 답은 앞서 보낸 같은 요청이 반영됐는지 알려 주지 않는다. */
export const receiveRefused = (error: unknown) =>
  rejectedForSure(error) && !(isCustomError(error) && error.statusCode === 403);

type ReceiveInput = Omit<LabelQueueReceiveRequest, 'idempotencyKey'>;

export const normalizeReceiveInput = (input: ReceiveInput): ReceiveInput => ({
  ids: [...new Set(input.ids.map((id) => id.toLowerCase()))].sort(),
  warehouseId: input.warehouseId.toLowerCase(),
  ...(input.expected && {
    expected: input.expected
      .map((line) => ({ id: line.id.toLowerCase(), copies: line.copies }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  }),
  ...(input.shelves && {
    shelves: input.shelves
      .map((shelf) => ({ ...shelf, id: shelf.id.toLowerCase() }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  }),
});

export const useReceiveQueue = () => {
  const qc = useQueryClient();

  return useMutation({
    networkMode: 'always',
    mutationFn: ({ idempotencyKey, ...input }: LabelQueueReceiveRequest) =>
      labelQueueClient.receive({
        ...normalizeReceiveInput(input),
        idempotencyKey,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      void qc.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds });
    },
    onSettled: () => refreshQueue(qc),
  });
};
useReceiveQueue.permission = [
  'inventory.stock.operate',
] as const satisfies PermissionRequirement;
