/** @jest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { CustomError, isCustomError } from '@/lib/api/customError';
import { useMoveImmediately, useWarehouses } from '@/lib/services/inventory';
import { MoveDialog } from './index';

jest.mock('@/lib/services/inventory', () => ({
  useMoveImmediately: jest.fn(),
  useWarehouses: jest.fn(),
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));
jest.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
jest.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label="창고"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="">창고 선택</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const warehouses = [
  { id: '00000000-0000-4000-8000-000000000001', name: '첫 창고' },
  { id: '00000000-0000-4000-8000-000000000002', name: '둘째 창고' },
];
const refetch = jest.fn();
const mutateAsync = jest.fn();
let warehouseResult: {
  data: typeof warehouses | undefined;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: Error | null;
  refetch: typeof refetch;
};
let movePending = false;

function renderDialog() {
  return render(<MoveDialog open onOpenChange={jest.fn()} />);
}

function fillExistingLine() {
  fireEvent.change(screen.getByPlaceholderText('SKU ID'), {
    target: { value: '00000000-0000-4000-8000-000000000011' },
  });
  fireEvent.change(screen.getByPlaceholderText('출발 위치 ID'), {
    target: { value: '00000000-0000-4000-8000-000000000012' },
  });
  fireEvent.change(screen.getByPlaceholderText('도착 위치 ID'), {
    target: { value: '00000000-0000-4000-8000-000000000013' },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  movePending = false;
  warehouseResult = {
    data: warehouses,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch,
  };
  jest
    .mocked(useWarehouses)
    .mockImplementation(
      () => warehouseResult as unknown as ReturnType<typeof useWarehouses>
    );
  jest.mocked(useMoveImmediately).mockImplementation(
    () =>
      ({
        mutateAsync,
        isPending: movePending,
      }) as unknown as ReturnType<typeof useMoveImmediately>
  );
  mutateAsync.mockResolvedValue({});
});

it('창고를 자동 선택하지 않고 명시 선택한 내부 ID만 이동 요청에 넣는다', async () => {
  renderDialog();
  fillExistingLine();

  expect(screen.getByRole('combobox', { name: '창고' })).toHaveProperty(
    'value',
    ''
  );
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(true);

  fireEvent.change(screen.getByRole('combobox', { name: '창고' }), {
    target: { value: warehouses[1].id },
  });
  fireEvent.click(screen.getByRole('button', { name: '이동 실행' }));

  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  expect(mutateAsync).toHaveBeenCalledWith(
    expect.objectContaining({ warehouseId: warehouses[1].id })
  );
});

it('취소하고 다시 열면 이전 창고를 자동 선택하지 않는다', () => {
  const onOpenChange = jest.fn();
  const view = render(<MoveDialog open onOpenChange={onOpenChange} />);
  fillExistingLine();

  fireEvent.change(screen.getByRole('combobox', { name: '창고' }), {
    target: { value: warehouses[0].id },
  });
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(onOpenChange).toHaveBeenCalledWith(false);

  view.rerender(<MoveDialog open={false} onOpenChange={onOpenChange} />);
  view.rerender(<MoveDialog open onOpenChange={onOpenChange} />);

  expect(screen.getByRole('combobox', { name: '창고' })).toHaveProperty(
    'value',
    ''
  );
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(true);
});

it('로딩, 권한 거절, 일반 오류와 재조회, 진짜 빈 목록을 구별하고 제출을 막는다', () => {
  const forbidden = new CustomError({ message: '거절', statusCode: 403 });
  expect(isCustomError(forbidden)).toBe(true);

  warehouseResult = {
    ...warehouseResult,
    data: undefined,
    isLoading: true,
    isFetching: true,
  };
  const view = renderDialog();

  expect(screen.getByText('창고 목록을 불러오는 중입니다.')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(true);

  warehouseResult = {
    ...warehouseResult,
    isLoading: false,
    isFetching: false,
    isError: true,
    error: forbidden,
  };
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);
  expect(screen.getByText('창고 목록을 볼 권한이 없습니다.')).toBeTruthy();

  warehouseResult = { ...warehouseResult, error: new Error('연결 실패') };
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);
  expect(screen.getByText('창고 목록을 불러오지 못했습니다.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
  expect(refetch).toHaveBeenCalledTimes(1);

  warehouseResult = {
    ...warehouseResult,
    data: [],
    isError: false,
    error: null,
  };
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);
  expect(screen.getByText('등록된 창고가 없습니다.')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(true);
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('창고 변경을 제출값에 반영하고 목록에서 사라진 ID는 무효화한다', () => {
  const view = renderDialog();
  fillExistingLine();
  const picker = screen.getByRole('combobox', { name: '창고' });

  fireEvent.change(picker, { target: { value: warehouses[0].id } });
  fireEvent.change(picker, { target: { value: warehouses[1].id } });
  expect(picker).toHaveProperty('value', warehouses[1].id);

  warehouseResult = { ...warehouseResult, data: [warehouses[0]] };
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);

  expect(screen.getByRole('combobox', { name: '창고' })).toHaveProperty(
    'value',
    ''
  );
  expect(
    screen.getByRole('button', { name: '이동 실행' }).hasAttribute('disabled')
  ).toBe(true);
});

it('이동 실패 뒤 선택을 유지해 재시도하고 처리 중 중복 제출을 막는다', async () => {
  mutateAsync.mockRejectedValueOnce(new Error('잠시 실패'));
  const view = renderDialog();
  fillExistingLine();
  fireEvent.change(screen.getByRole('combobox', { name: '창고' }), {
    target: { value: warehouses[0].id },
  });

  fireEvent.click(screen.getByRole('button', { name: '이동 실행' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('잠시 실패'));
  expect(screen.getByRole('combobox', { name: '창고' })).toHaveProperty(
    'value',
    warehouses[0].id
  );

  movePending = true;
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);
  expect(
    screen.getByRole('button', { name: '처리 중…' }).hasAttribute('disabled')
  ).toBe(true);

  movePending = false;
  view.rerender(<MoveDialog open onOpenChange={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '이동 실행' }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
});
