'use client';

import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { isCustomError } from '@/lib/api/customError';
import {
  labelQueueClient,
  type LabelQueueAddItem,
  type LabelQueueSort,
} from '@/lib/api/domains/inventory/label-queue.client';
import { inventoryQueryKeys } from '@/lib/services/inventory/query-keys';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const LABEL_QUEUE_KEY = ['label-queue'] as const;

export const labelQueueKey = (sort: LabelQueueSort) => [...LABEL_QUEUE_KEY, sort] as const;

const refreshQueue = (qc: QueryClient) => qc.invalidateQueries({ queryKey: LABEL_QUEUE_KEY });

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
useAddToLabelQueue.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

export const useSetQueueCopies = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, copies }: { id: string; copies: number }) => labelQueueClient.setCopies(id, copies),
    onSettled: () => refreshQueue(qc),
  });
};
useSetQueueCopies.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

export const useDeleteQueueLines = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) => labelQueueClient.remove(body),
    onSettled: () => refreshQueue(qc),
  });
};
useDeleteQueueLines.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

export const useConsumeQueue = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: { id: string; copies: number }[]) => labelQueueClient.consume(items),
    onSettled: () => refreshQueue(qc),
  });
};
useConsumeQueue.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

export function rejectedForSure(error: unknown): boolean {
  if (!isCustomError(error)) return false;

  const status = error.statusCode;

  return status >= 400 && status < 500 && ![401, 408, 409, 429].includes(status);
}

export interface ReceiveInput {
  ids: string[];
  warehouseId: string;
}

const receiveSignature = (input: ReceiveInput) => JSON.stringify([input.warehouseId, input.ids]);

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
      labelQueueClient.receive({ ...input, idempotencyKey: keyFor(input) }),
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
useReceiveQueue.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;
