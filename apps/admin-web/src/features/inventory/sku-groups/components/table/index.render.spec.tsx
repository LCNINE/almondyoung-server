/**
 * @jest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import type { SkuGroupResponseDto } from '@/lib/types/dto/inventory';
import { SkuGroupsTable } from '.';

let query = '';
let groups: SkuGroupResponseDto[] = [];

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/inventory/sku-groups',
}));
jest.mock('@/lib/services/inventory', () => ({
  useSkuGroups: () => ({ data: groups, isLoading: false, isFetching: false }),
  useCreateSkuGroup: jest.fn(),
  useUpdateSkuGroup: jest.fn(),
  useDeleteSkuGroup: jest.fn(),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => false }),
}));
jest.mock('@/hooks/table/columns/use-sku-groups-table-columns', () => ({
  useSkuGroupsTableColumns: () => [{ accessorKey: 'name', header: '그룹명' }],
}));
jest.mock('../group-form-dialog', () => ({ GroupFormDialog: () => null }));
jest.mock('../delete-group-dialog', () => ({ DeleteGroupDialog: () => null }));
jest.mock('../members-drawer', () => ({ MembersDrawer: () => null }));

const group = (name: string, code: string): SkuGroupResponseDto => ({
  id: code,
  name,
  code,
  description: null,
  memberCount: 0,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
});

const show = (nextQuery: string) => {
  query = nextQuery;
  render(<SkuGroupsTable />);
};

beforeEach(() => {
  groups = [group('Brush 세트', 'GRP-1'), group('마커펜', 'GRP-2')];
});

afterEach(cleanup);

it.each([
  ['그룹명', 'q=brush', 'Brush 세트', '마커펜'],
  ['그룹 코드', 'q=%20grp-2%20', '마커펜', 'Brush 세트'],
])('%s 로 목록을 거른다', (_, search, found, hidden) => {
  show(search);

  expect(screen.getByText(found)).toBeTruthy();
  expect(screen.queryByText(hidden)).toBeNull();
});

it('맞는 그룹이 없으면 검색 결과가 없다고 알린다', () => {
  show('q=없는그룹');

  expect(screen.getByText('검색 결과가 없어요')).toBeTruthy();
});

it('걸러진 결과를 쪽마다 나눠 보인다', () => {
  groups = [
    group('마커펜', 'M-0'),
    ...Array.from({ length: 51 }, (_, i) => group(`브러쉬 ${i + 1}호`, `B-${i}`)),
  ];

  show('q=브러쉬&page=2');

  expect(screen.getByText('브러쉬 51호')).toBeTruthy();
  expect(screen.queryByText('브러쉬 50호')).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '다음 페이지' })
      .disabled
  ).toBe(true);
});
