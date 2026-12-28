import { useQueryParams } from '../../use-query-params';

export const useInboundPendingTableQuery = () => {
  const queryObject = useQueryParams(['pendingWarehouseId']);
  const { pendingWarehouseId } = queryObject;

  return { warehouseId: pendingWarehouseId ?? undefined, raw: queryObject };
};
