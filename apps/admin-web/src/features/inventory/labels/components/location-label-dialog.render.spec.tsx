/** @jest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  useLocationLabelImages,
  useLocationRacks,
} from '@/lib/services/inventory';
import { LocationLabelDialog } from './location-label-dialog';

jest.mock('@/lib/services/inventory', () => ({
  useLocationLabelImages: jest.fn(),
  useLocationRacks: jest.fn(),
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
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
jest.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <select
      aria-label="랙"
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="">랙 선택</option>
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

function isDisabled(element: HTMLElement): boolean {
  return (element as HTMLButtonElement | HTMLSelectElement).disabled;
}

const RACK_ID = '00000000-0000-4000-8000-0000000000a7';
const rack = { id: RACK_ID, rackNumber: 7, column: { columnName: 'A' } };
const PNG = 'iVBORw0KGgo=';

type RackState = {
  data?: (typeof rack)[];
  isLoading?: boolean;
  isFetching?: boolean;
  isError?: boolean;
  isSuccess?: boolean;
};

const refetch = jest.fn();
let rackState: RackState;

function setRacks(next: RackState) {
  rackState = {
    isLoading: false,
    isFetching: false,
    isError: false,
    isSuccess: false,
    ...next,
  };
}

const mutateAsync = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  (useLocationRacks as jest.Mock).mockImplementation(() => ({
    ...rackState,
    refetch,
  }));
  jest.mocked(useLocationLabelImages).mockImplementation(
    () =>
      ({
        mutateAsync,
        isPending: false,
      }) as unknown as ReturnType<typeof useLocationLabelImages>
  );
  mutateAsync.mockResolvedValue({
    format: 'png',
    data: '',
    images: [{ widthMm: 50, heightMm: 30, copies: 2, png: PNG }],
    labels: 2,
    skipped: [],
  });
});

function renderRackDialog() {
  return render(
    <LocationLabelDialog
      mode="rack"
      warehouseId="wh-1"
      open
      onOpenChange={() => {}}
    />
  );
}

async function pickRackAndPreview() {
  fireEvent.change(screen.getByLabelText('랙'), {
    target: { value: RACK_ID },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
  });

  expect(isDisabled(screen.getByRole('button', { name: '2장 인쇄' }))).toBe(
    false
  );
}

describe('랙 라벨 대화상자의 랙 목록 상태', () => {
  it('랙 목록을 못 불러오면 오류와 다시 불러오기를 보이고 고르기·미리보기를 막는다', () => {
    setRacks({ isError: true });

    renderRackDialog();

    expect(screen.getByRole('alert').textContent).toContain(
      '랙 목록을 불러오지 못했어요.'
    );
    expect(screen.queryByText(/활성 랙이 없어요/)).toBeNull();
    expect(isDisabled(screen.getByLabelText('랙'))).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: '미리보기' }))).toBe(
      true
    );

    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('정상으로 0개면 오류가 아니라 랙을 먼저 만들라고 안내한다', () => {
    setRacks({ isSuccess: true, data: [] });

    renderRackDialog();

    expect(screen.getByText(/이 창고에는 활성 랙이 없어요/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(isDisabled(screen.getByLabelText('랙'))).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: '미리보기' }))).toBe(
      true
    );
  });

  it('미리보기 뒤 랙 재조회가 실패하면 남은 미리보기를 버리고 인쇄를 막는다', async () => {
    setRacks({ isSuccess: true, data: [rack] });
    const view = renderRackDialog();
    await pickRackAndPreview();

    setRacks({ isError: true, data: [rack] });
    view.rerender(
      <LocationLabelDialog
        mode="rack"
        warehouseId="wh-1"
        open
        onOpenChange={() => {}}
      />
    );

    expect(screen.queryByRole('button', { name: '2장 인쇄' })).toBeNull();
    expect(isDisabled(screen.getByRole('button', { name: '인쇄' }))).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: '미리보기' }))).toBe(
      true
    );
  });

  it('미리보기 뒤 고른 랙이 새 목록에서 사라지면 다시 고를 때까지 인쇄를 막는다', async () => {
    setRacks({ isSuccess: true, data: [rack] });
    const view = renderRackDialog();
    await pickRackAndPreview();

    setRacks({ isSuccess: true, data: [] });
    view.rerender(
      <LocationLabelDialog
        mode="rack"
        warehouseId="wh-1"
        open
        onOpenChange={() => {}}
      />
    );

    expect(isDisabled(screen.getByRole('button', { name: '인쇄' }))).toBe(true);
    expect(screen.getByText(/고른 랙이 목록에 없어요/)).toBeTruthy();
  });
});
