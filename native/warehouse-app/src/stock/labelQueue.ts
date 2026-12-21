import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';

export type LabelQueueSort = 'created' | 'name' | 'supplier';

export interface LabelQueueLine {
  id: string;
  skuId: string;
  skuCode: string;
  barcode: string | null;
  productName: string;
  optionName: string;
  supplierName: string | null;
  received: boolean;
  copies: number;
  deleted: boolean;
  createdAt: string;
}

const PATH = '/inventory/label-queue';

export function useLabelQueue(sort: LabelQueueSort) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['label-queue', sort],
    queryFn: () =>
      api.request<{ lines?: LabelQueueLine[] }>({
        path: `${PATH}?sort=${sort}`,
      }),
    select: (res) => res.lines ?? [],
  });
}

function useQueueMutation<I, R>(
  send: (input: I) => Promise<R>,
  also: string[] = []
) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['label-queue'] });
      for (const key of also) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

export function useAddToLabelQueue() {
  const api = useApiClient();

  return useQueueMutation(
    (items: { skuId: string; copies: number; received: boolean }[]) =>
      api.request<{ added: number }>({
        method: 'POST',
        path: PATH,
        body: { items },
      })
  );
}

export function useSetQueueCopies() {
  const api = useApiClient();

  return useQueueMutation((input: { id: string; copies: number }) =>
    api.request<LabelQueueLine>({
      method: 'PATCH',
      path: `${PATH}/${encodeURIComponent(input.id)}`,
      body: { copies: input.copies },
    })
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
    (input: { ids: string[]; warehouseId: string; idempotencyKey: string }) =>
      api.request<{ received: number; lineIds: string[] }>({
        method: 'POST',
        path: `${PATH}/receive`,
        body: { ...input, contractVersion: 2 },
        idempotencyKey: input.idempotencyKey,
      }),
    ['stock-groups']
  );
}
