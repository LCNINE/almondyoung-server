'use client';

import { useRef } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { isCustomError } from '@/lib/api/customError';
import {
  labelQueueClient,
  type LabelQueueAddItem,
  type LabelQueueExpectedLine,
  type LabelQueueSort,
} from '@/lib/api/domains/inventory/label-queue.client';
import { inventoryQueryKeys } from '@/lib/services/inventory/query-keys';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const LABEL_QUEUE_KEY = ['label-queue'] as const;

export const labelQueueKey = (sort: LabelQueueSort) =>
  [...LABEL_QUEUE_KEY, sort] as const;

const refreshQueue = (qc: QueryClient) =>
  qc.invalidateQueries({ queryKey: LABEL_QUEUE_KEY });

export const useLabelQueue = (sort: LabelQueueSort) =>
  useQuery({
    queryKey: labelQueueKey(sort),
    queryFn: () => labelQueueClient.list(sort),
    staleTime: 0,
    retry: false,
  });

export const useAddToLabelQueue = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: LabelQueueAddItem[]) => labelQueueClient.add(items),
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

export interface ReceiveInput {
  ids: string[];
  warehouseId: string;
  expected?: LabelQueueExpectedLine[];
}

export const normalizeReceiveInput = (input: ReceiveInput): ReceiveInput => ({
  ids: [...new Set(input.ids.map((id) => id.toLowerCase()))].sort(),
  warehouseId: input.warehouseId.toLowerCase(),
  ...(input.expected && {
    expected: input.expected
      .map((line) => ({ id: line.id.toLowerCase(), copies: line.copies }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  }),
});

const receiveSignature = (input: ReceiveInput) => {
  const normal = normalizeReceiveInput(input);

  return JSON.stringify([normal.warehouseId, normal.ids, normal.expected]);
};

export const useReceiveQueue = () => {
  const qc = useQueryClient();
  const keys = useRef(new Map<string, string>());

  const keyFor = (input: ReceiveInput) => {
    const signature = receiveSignature(input);
    const kept = keys.current.get(signature);

    if (kept) return kept;

    const fresh = crypto.randomUUID();
    keys.current.set(signature, fresh);

    return fresh;
  };

  return useMutation({
    mutationFn: (input: ReceiveInput) =>
      labelQueueClient.receive({
        ...normalizeReceiveInput(input),
        idempotencyKey: keyFor(input),
      }),
    onSuccess: (_data, input) => {
      keys.current.delete(receiveSignature(input));
      void qc.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      void qc.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds });
    },
    onError: (error, input) => {
      if (rejectedForSure(error)) keys.current.delete(receiveSignature(input));
    },
    onSettled: () => refreshQueue(qc),
  });
};
useReceiveQueue.permission = [
  'inventory.stock.operate',
] as const satisfies PermissionRequirement;
