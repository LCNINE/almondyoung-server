import { useQueryParams } from '../../use-query-params';

export const useInboundPendingTableQuery = () => {
  // 입고 이력 탭의 warehouseId 필터와 섞이지 않게 키를 따로 둔다
  const queryObject = useQueryParams(['pendingWarehouseId']);
  const { pendingWarehouseId } = queryObject;

  return { warehouseId: pendingWarehouseId ?? undefined, raw: queryObject };
};
