import { useLocationsTableQuery } from './use-locations-table-query';
import { useQueryParams } from '../../use-query-params';

jest.mock('../../use-query-params', () => ({ useQueryParams: jest.fn() }));

const params = (overrides: Record<string, string | undefined>) => ({
  page: undefined,
  q: undefined,
  search: undefined,
  type: undefined,
  columnName: undefined,
  rackNumber: undefined,
  isActive: undefined,
  sortBy: undefined,
  sortOrder: undefined,
  warehouseId: undefined,
  ...overrides,
});

describe('useLocationsTableQuery', () => {
  it('검색창 값을 로케이션 코드 검색어로 보낸다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(params({ q: 'A-01-02' }));

    expect(useLocationsTableQuery().searchParams.search).toBe('A-01-02');
  });

  it('스캐너가 붙인 앞뒤 공백은 지운다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(
      params({ q: '  A-01-02 \t' })
    );

    expect(useLocationsTableQuery().searchParams.search).toBe('A-01-02');
  });

  it('공백뿐인 검색어는 보내지 않는다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(params({ q: '   ' }));

    expect(useLocationsTableQuery().searchParams.search).toBeUndefined();
  });

  it('검색창이 비어 있으면 필터 칸의 검색어를 그대로 쓴다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(params({ search: 'B-03' }));

    expect(useLocationsTableQuery().searchParams.search).toBe('B-03');
  });

  it('검색창과 필터 칸이 둘 다 있으면 방금 찍은 검색창 값을 쓴다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(
      params({ q: 'A-01-02', search: 'B-03' })
    );

    expect(useLocationsTableQuery().searchParams.search).toBe('A-01-02');
  });

  it('검색어와 다른 필터·쪽 번호는 그대로 함께 보낸다', () => {
    (useQueryParams as jest.Mock).mockReturnValue(
      params({
        q: 'A-01-02',
        page: '2',
        type: 'standard',
        columnName: 'A',
        rackNumber: '1',
        isActive: 'true',
        sortBy: 'code',
        sortOrder: 'asc',
        warehouseId: 'w-1',
      })
    );

    const { searchParams, warehouseId } = useLocationsTableQuery({
      pageSize: 20,
    });

    expect(searchParams).toEqual({
      limit: 20,
      page: 2,
      search: 'A-01-02',
      type: 'standard',
      columnName: 'A',
      rackNumber: 1,
      isActive: true,
      sortBy: 'code',
      sortOrder: 'asc',
    });
    expect(warehouseId).toBe('w-1');
  });
});
