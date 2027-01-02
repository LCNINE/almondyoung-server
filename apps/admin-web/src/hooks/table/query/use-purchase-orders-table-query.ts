import { useQueryParams } from '../../use-query-params';
import type { PurchaseOrderListFilters } from '@/lib/types/dto/inventory';

type UsePurchaseOrdersTableQueryProps = {
  pageSize?: number;
};

export const usePurchaseOrdersTableQuery = ({
  pageSize = 20,
}: UsePurchaseOrdersTableQueryProps = {}) => {
  const queryObject = useQueryParams(['page', 'status', 'type', 'hasDiscrepancy']);

  const { page, status, type, hasDiscrepancy } = queryObject;

  const searchParams: PurchaseOrderListFilters = {
    limit: pageSize,
    offset: page ? (Number(page) - 1) * pageSize : 0,
    status: (status as PurchaseOrderListFilters['status']) || undefined,
    type: (type as PurchaseOrderListFilters['type']) || undefined,
    hasDiscrepancy: hasDiscrepancy === 'true' ? 'true' : undefined,
  };

  return { searchParams, raw: queryObject };
};
