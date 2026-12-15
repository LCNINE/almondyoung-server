import { useQueries } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { useReceivingReturns } from '../../domains/customer-returns/api';
import {
  useExpectedArrivals,
  usePutawayPending,
} from '../../domains/inbound/queries';
import { seoulDayStart } from '../../domains/outbound/batchStatus';
import { useBatchesCreatedSince } from '../../domains/outbound/queries';
import { usePendingRefills } from '../../domains/outbound/refills';
import {
  fetchBatchLabelStates,
  fetchBatchWorkItems,
  type BatchWorkItem,
} from '../../domains/outbound/waybillLabel';
import {
  batchRowOf,
  outboundTotals,
  putawayTotals,
  returnTotals,
} from '../home/homeStats';
import { attentionItems, type WorkCounts } from './workCounts';

const NO_FILTER = { q: '', barcode: '' };

export function useWorkCounts(warehouseId: string | null): WorkCounts {
  const api = useApiClient();
  const since = useBatchesCreatedSince(warehouseId, seoulDayStart(new Date()));
  const batches = (since.data ?? []).filter(
    (batch) => batch.status !== 'canceled'
  );
  const work = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['batch-work-items', batch.id],
      refetchInterval: (query: { state: { data?: BatchWorkItem[] } }) =>
        query.state.data &&
        batchRowOf(batch.id, query.state.data).status === '출고 완료'
          ? false
          : 10_000,
      queryFn: () => fetchBatchWorkItems(api, batch.id),
    })),
  });
  const labels = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['waybill-label-states', batch.id],
      refetchInterval: 30_000,
      queryFn: () => fetchBatchLabelStates(api, batch.id),
    })),
  });
  const refills = usePendingRefills(warehouseId);
  const arrivals = useExpectedArrivals(warehouseId);
  const pending = usePutawayPending(warehouseId, 'all');
  const returns = useReceivingReturns(warehouseId ?? '', NO_FILTER);

  if (warehouseId === null)
    return {
      outbound: null,
      inbound: null,
      putaway: null,
      returns: null,
      attention: null,
      putawayMore: false,
      returnsMore: false,
    };

  const rows = work.map((query, i) =>
    query.data ? batchRowOf(batches[i].id, query.data) : null
  );
  const outLoaded = since.data !== undefined && rows.every((row) => row);
  const out = outboundTotals(rows.flatMap((row) => (row ? [row] : [])));
  const labelsLoaded =
    since.data !== undefined && labels.every((query) => query.data);
  const attention =
    labelsLoaded && refills.data
      ? attentionItems(
          labels.flatMap((query) => query.data ?? []),
          refills.data.length
        )
      : null;

  return {
    outbound: outLoaded ? out.planned - out.shipped : null,
    inbound: arrivals.data
      ? arrivals.data.arrivals.filter((a) => a.source === 'purchase_order')
          .length
      : null,
    putaway: pending.data ? putawayTotals(pending.data.items).qty : null,
    returns: returns.data ? returnTotals(returns.data.items).arrive : null,
    attention,
    putawayMore: pending.hasNextPage || pending.data?.truncated === true,
    returnsMore:
      returns.data !== undefined &&
      returns.data.total > returns.data.items.length,
  };
}
