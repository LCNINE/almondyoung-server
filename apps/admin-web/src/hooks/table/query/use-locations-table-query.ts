import { useQueryParams } from '../../use-query-params';
import type {
  LocationFiltersDto,
  LocationType,
} from '@/lib/types/dto/inventory';

type UseLocationsTableQueryProps = {
  pageSize?: number;
};

export const useLocationsTableQuery = ({
  pageSize = 20,
}: UseLocationsTableQueryProps = {}) => {
  const queryObject = useQueryParams([
    'page',
    'q',
    'search',
    'type',
    'columnName',
    'rackNumber',
    'isActive',
    'sortBy',
    'sortOrder',
    'warehouseId',
  ]);

  const {
    page,
    q,
    search,
    type,
    columnName,
    rackNumber,
    isActive,
    sortBy,
    sortOrder,
    warehouseId,
  } = queryObject;

  // 스캐너로 찍은 위치 바코드(= 로케이션 코드)가 검색창으로 들어온다
  const keyword = q?.trim() || search || undefined;

  const searchParams: LocationFiltersDto = {
    limit: pageSize,
    page: page ? Number(page) : 1,
    search: keyword,
    type: (type as LocationType) || undefined,
    columnName: columnName || undefined,
    rackNumber: rackNumber ? Number(rackNumber) : undefined,
    isActive:
      isActive !== undefined && isActive !== ''
        ? isActive === 'true'
        : undefined,
    sortBy: sortBy || undefined,
    sortOrder: (sortOrder as 'asc' | 'desc') || undefined,
  };

  return { searchParams, raw: queryObject, warehouseId: warehouseId ?? '' };
};
