/** @jest-environment jsdom */

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { DataTableSearch } from '@/components/data-table/data-table-search';
import {
  useLocationLabelImages,
  useLocationRacks,
  useSkuLabelImages,
} from '@/lib/services/inventory';
import { focusSearchOnClose } from '../lib/search-focus';
import { LocationLabelDialog } from './location-label-dialog';
import { SkuLabelDialog } from './sku-label-dialog';

const replace = jest.fn();
let search = '';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => '/inventory/skus',
  useRouter: () => ({ replace }),
}));

jest.mock('@/lib/services/inventory', () => ({
  useSkuLabelImages: jest.fn(),
  useLocationLabelImages: jest.fn(),
  useLocationRacks: jest.fn(),
}));

const idleMutation = {
  mutate: jest.fn(),
  mutateAsync: jest.fn(),
  reset: jest.fn(),
  isPending: false,
};

beforeEach(() => {
  replace.mockReset();
  search = 'q=SKU-0001';
  jest
    .mocked(useSkuLabelImages)
    .mockReturnValue(
      idleMutation as unknown as ReturnType<typeof useSkuLabelImages>
    );
  jest
    .mocked(useLocationLabelImages)
    .mockReturnValue(
      idleMutation as unknown as ReturnType<typeof useLocationLabelImages>
    );
  jest.mocked(useLocationRacks).mockReturnValue({
    data: [],
    isLoading: false,
    isFetching: false,
    isError: false,
    isSuccess: true,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useLocationRacks>);
});

function SkuHarness() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <DataTableSearch placeholder="검색" submitOnEnter inputRef={searchRef} />
      <button onClick={() => setOpen(true)}>라벨 출력</button>
      <SkuLabelDialog
        skus={[
          { id: 'sku-1', code: 'SKU-0001', name: '샘플', barcode: '0000' },
        ]}
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={focusSearchOnClose(searchRef)}
      />
    </>
  );
}

function LocationHarness() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'selected' | 'rack' | null>(null);
  const onCloseAutoFocus = focusSearchOnClose(searchRef);

  return (
    <>
      <DataTableSearch placeholder="검색" submitOnEnter inputRef={searchRef} />
      <button onClick={() => setMode('rack')}>랙 라벨 출력</button>
      <button onClick={() => setMode('selected')}>라벨 출력</button>
      {mode === 'rack' ? (
        <LocationLabelDialog
          key="rack"
          mode="rack"
          warehouseId="wh-1"
          open
          onOpenChange={(open) => {
            if (!open) setMode(null);
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      ) : (
        <LocationLabelDialog
          key="selected"
          mode="selected"
          locations={[{ id: 'loc-1', code: 'T-01-05' }]}
          open={mode === 'selected'}
          onOpenChange={(open) => {
            if (!open) setMode(null);
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </>
  );
}

async function expectNextScanSearches(
  user: ReturnType<typeof userEvent.setup>,
  code: string
) {
  const input = screen.getByLabelText<HTMLInputElement>('검색');

  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);

  await user.keyboard(`${code}{Enter}`);

  expect(replace).toHaveBeenLastCalledWith(
    `/inventory/skus?q=${encodeURIComponent(code)}`
  );
}

describe('라벨 창을 닫은 뒤 검색창', () => {
  it('SKU 라벨 창을 닫으면 검색창으로 돌아와 클릭 없이 다음 스캔을 찾는다', async () => {
    const user = userEvent.setup();
    render(<SkuHarness />);

    await user.click(screen.getByRole('button', { name: '라벨 출력' }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await expectNextScanSearches(user, '880900000027');
  });

  it('고른 칸 로케이션 라벨 창을 닫아도 검색창으로 돌아온다', async () => {
    const user = userEvent.setup();
    render(<LocationHarness />);

    await user.click(screen.getByRole('button', { name: '라벨 출력' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await expectNextScanSearches(user, 'T-01-23');
  });

  it('랙 라벨 창은 닫힐 때 화면에서 빠져도 검색창으로 돌아온다', async () => {
    const user = userEvent.setup();
    render(<LocationHarness />);

    await user.click(screen.getByRole('button', { name: '랙 라벨 출력' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await expectNextScanSearches(user, 'T-02-01');
  });

  it('검색창이 아직 없으면 창의 기본 포커스 처리를 막지 않는다', () => {
    const event = new Event('focusScope.autoFocusOnUnmount', {
      cancelable: true,
    });

    focusSearchOnClose({ current: null })(event);

    expect(event.defaultPrevented).toBe(false);
  });
});
