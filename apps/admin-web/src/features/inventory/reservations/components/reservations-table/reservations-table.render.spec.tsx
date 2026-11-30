/**
 * @jest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReservationDto } from '@/lib/types/dto/inventory';
import { ReservationsTable } from '.';

let mockHeld = new Set<string>([
  'fulfillment.reservation.transfer',
  'fulfillment.shipment.read',
]);
let mockPermissionLoading = false;
// 훅이 선언한 권한을 그대로 판정한다 — 선언이 바뀌면 이 스펙이 알아챈다
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    isPermissionLoading: mockPermissionLoading,
    canRun: (...actions: { permission: never }[]) => {
      const { requirementMet } = jest.requireActual<
        typeof import('@/lib/auth/mutation-permission')
      >('@/lib/auth/mutation-permission');
      return actions.every((a) => requirementMet(mockHeld, a.permission));
    },
  }),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useChangeAllocationTier: Object.assign(jest.fn(), {
    permission: jest.requireActual<
      typeof import('@/lib/services/orders/mutations')
    >('@/lib/services/orders/mutations').useChangeAllocationTier.permission,
  }),
}));
jest.mock('@/features/order/allocation-tier/allocation-tier-dialog', () => ({
  AllocationTierDialog: ({
    target,
  }: {
    target: {
      fulfillmentOrderId: string;
      orderText: string | null;
      tier: string;
    } | null;
  }) =>
    target && (
      <div role="dialog">{`${target.orderText} ${target.fulfillmentOrderId} ${target.tier} 순위 창`}</div>
    ),
}));
jest.mock('@/components/table/table-cells/common', () => ({
  DateCell: () => null,
}));
// 표 틀(주소 쿼리·페이지)은 이 화면의 판단이 아니다 — 줄과 칸만 그린다
jest.mock('@/hooks/use-data-table', () => {
  const table = jest.requireActual<typeof import('@tanstack/react-table')>(
    '@tanstack/react-table'
  );
  return {
    useDataTable: ({
      data,
      columns,
    }: {
      data: unknown[];
      columns: import('@tanstack/react-table').ColumnDef<unknown>[];
    }) => ({
      table: table.useReactTable({
        data,
        columns,
        getCoreRowModel: table.getCoreRowModel(),
      }),
    }),
  };
});
jest.mock('@/components/data-table', () => {
  const { flexRender } = jest.requireActual<
    typeof import('@tanstack/react-table')
  >('@tanstack/react-table');
  return {
    DataTable: ({
      table,
    }: {
      table: import('@tanstack/react-table').Table<unknown>;
    }) => (
      <table>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    ),
  };
});

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

const reservation = (
  id: string,
  over: Partial<ReservationDto> = {}
): ReservationDto => ({
  id: `${id}-0000-0000`,
  targetType: 'SHIPMENT_LINE',
  targetId: `line-${id}-0000`,
  skuId: `sku-${id}-0000`,
  warehouseId: 'w1',
  quantity: 2,
  status: 'confirmed',
  fulfillmentOrderItemId: null,
  fulfillmentOrderId: `fo-${id}`,
  timeoutAt: null,
  reason: null,
  createdAt: '2026-11-29T00:00:00Z',
  updatedAt: '2026-11-29T00:00:00Z',
  ...over,
});

const rowOf = (id: string) =>
  screen.getByText(`${id}-0000-0…`).closest('tr') as HTMLElement;
const tierMenu = (row: HTMLElement) =>
  within(row).queryByRole('button', { name: '순위 바꾸기' });

beforeEach(() => {
  mockPermissionLoading = false;
  mockHeld = new Set([
    'fulfillment.reservation.transfer',
    'fulfillment.shipment.read',
  ]);
});

it('확정된 상자 줄 예약은 그 주문의 순위를 바꾸는 창을 연다 — 해제 버튼은 없다', async () => {
  render(<ReservationsTable data={[reservation('a')]} isLoading={false} />);

  const row = rowOf('a');
  expect(within(row).queryByRole('button', { name: '해제' })).toBeNull();
  await userEvent.click(tierMenu(row)!);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '후순위' }));
  expect(screen.getByRole('dialog').textContent).toBe('null fo-a low 순위 창');
});

it('출고주문이 없는 예약, 풀린 예약에는 «순위 바꾸기» 가 없다', () => {
  render(
    <ReservationsTable
      data={[
        reservation('a', { fulfillmentOrderId: null }),
        reservation('b', { status: 'released' }),
      ]}
      isLoading={false}
    />
  );

  expect(tierMenu(rowOf('a'))).toBeNull();
  expect(tierMenu(rowOf('b'))).toBeNull();
});

it('순위를 바꿀 권한이 없으면 «순위 바꾸기» 대신 담당자가 바꾼다고 알린다 — 대상이 아닌 줄엔 아무것도 없다', () => {
  mockHeld = new Set();
  render(
    <ReservationsTable
      data={[reservation('a'), reservation('b', { status: 'released' })]}
      isLoading={false}
    />
  );

  expect(tierMenu(rowOf('a'))).toBeNull();
  expect(within(rowOf('a')).getByText('순위는 담당자가 바꿉니다')).toBeTruthy();
  expect(within(rowOf('b')).queryByText('순위는 담당자가 바꿉니다')).toBeNull();
});

it('권한을 확인하는 동안은 «담당자가 바꿉니다» 를 띄우지 않는다', () => {
  mockHeld = new Set();
  mockPermissionLoading = true;
  render(<ReservationsTable data={[reservation('a')]} isLoading={false} />);

  expect(tierMenu(rowOf('a'))).toBeNull();
  expect(within(rowOf('a')).queryByText('순위는 담당자가 바꿉니다')).toBeNull();
});

it('바꿀 권한은 있어도 미리보기를 읽을 권한(출고 작업 조회)이 없으면 메뉴가 없다', () => {
  mockHeld = new Set(['fulfillment.reservation.transfer']);
  render(<ReservationsTable data={[reservation('a')]} isLoading={false} />);

  expect(tierMenu(rowOf('a'))).toBeNull();
});
