import { useQueries } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { loadFailed } from '../../core/data/loadFailed';
import { useReceivingReturns } from '../../domains/customer-returns/api';
import {
  useExpectedArrivals,
  usePutawayPending,
} from '../../domains/inbound/queries';
import { seoulDayStart } from '../../domains/outbound/batchStatus';
import { useBatchesCreatedSince } from '../../domains/outbound/queries';
import { usePrintRequests } from '../../domains/outbound/printRequests';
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

/** attention 이 false 면 먼저 볼 것(송장 상태·보충)을 불러오지 않는다 — 창고 고르기의 줄이 쓴다. */
export function useWorkCounts(
  warehouseId: string | null,
  { attention: withAttention = true }: { attention?: boolean } = {}
): WorkCounts {
  const api = useApiClient();
  const since = useBatchesCreatedSince(warehouseId, seoulDayStart(new Date()));
  const batches = (Array.isArray(since.data) ? since.data : []).filter(
    (batch) => batch.status !== 'canceled'
  );
  const work = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['batch-work-items', batch.id],
      refetchInterval: (query: { state: { data?: BatchWorkItem[] } }) =>
        Array.isArray(query.state.data) &&
        batchRowOf(batch.id, query.state.data).status === '출고 완료'
          ? false
          : 30_000,
      queryFn: () => fetchBatchWorkItems(api, batch.id),
    })),
  });
  const labels = useQueries({
    queries: (withAttention ? batches : []).map((batch) => ({
      queryKey: ['waybill-label-states', batch.id],
      refetchInterval: 30_000,
      queryFn: () => fetchBatchLabelStates(api, batch.id),
    })),
  });
  const refills = usePendingRefills(withAttention ? warehouseId : null);
  const prints = usePrintRequests(withAttention ? warehouseId : null);
  const printsFailed = loadFailed(prints);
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
    Array.isArray(query.data) ? batchRowOf(batches[i].id, query.data) : null
  );
  const outLoaded =
    Array.isArray(since.data) &&
    !since.isError &&
    rows.every((row) => row) &&
    work.every((query) => !query.isError);
  const out = outboundTotals(rows.flatMap((row) => (row ? [row] : [])));
  const labelsLoaded =
    Array.isArray(since.data) &&
    !since.isError &&
    labels.every((query) => Array.isArray(query.data) && !query.isError);
  const attention =
    labelsLoaded &&
    Array.isArray(refills.data) &&
    !refills.isError &&
    (printsFailed || prints.data)
      ? attentionItems(
          labels.flatMap((query) => query.data ?? []),
          refills.data.length,
          // 이 조회만 실패했을 때 취소·결품 안내까지 가리지 않는다.
          printsFailed || !prints.data ? null : prints.data.length
        )
      : null;
  const arrivalList = arrivals.data?.arrivals;
  const putawayItems = pending.data?.items;
  const returnItems = returns.data?.items;

  return {
    outbound: outLoaded ? out.planned - out.shipped : null,
    inbound:
      Array.isArray(arrivalList) && !arrivals.isError
        ? arrivalList.filter((a) => a.source === 'purchase_order').length
        : null,
    putaway:
      pending.data && Array.isArray(putawayItems) && !pending.isError
        ? putawayTotals(putawayItems).qty
        : null,
    returns:
      Array.isArray(returnItems) && !returns.isError
        ? returnTotals(returnItems).arrive
        : null,
    attention,
    putawayMore: pending.hasNextPage || pending.data?.truncated === true,
    returnsMore:
      Array.isArray(returnItems) &&
      typeof returns.data?.total === 'number' &&
      returns.data.total > returnItems.length,
  };
}
