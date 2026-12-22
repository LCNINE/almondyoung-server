/**
 * @jest-environment jsdom
 */
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { userApi } from '@/lib/api/domains/users';
import { authQueryKeys } from '@/lib/services/auth';
import { useMyPermissions } from '@/lib/services/auth/queries';
import type { MyPermissions } from '@/lib/auth/my-permissions';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { StockSummaryByGroupResponseDto } from '@/lib/types/dto/inventory';
import { group, sku, stockPage } from '../../utils/__fixtures__/stock';
import type { StockTarget } from '../../utils/selection';
import { saveStockWorkbook } from '../../utils/stock-export';
import type { StockListState } from '../../utils/stock-query';
import { BarcodePrintButton, ExportMenu } from './export-menu';

jest.mock('@/lib/api/domains/users', () => ({
  userApi: { getMyPermissions: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { info: jest.fn(), error: jest.fn(), success: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { getStockSummaryByGroup: jest.fn() },
}));

jest.mock('../../utils/stock-export', () => ({
  ...jest.requireActual('../../utils/stock-export'),
  saveStockWorkbook: jest.fn(),
}));

const labelDialog = jest.fn();

jest.mock('@/features/inventory/labels/components/sku-label-dialog', () => ({
  SkuLabelDialog: (props: { skus: unknown[]; open: boolean }) => {
    labelDialog(props);

    return props.open ? <div role="dialog">라벨 창</div> : null;
  },
}));

const many = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    group({
      groupId: `g-${from + i}`,
      skus: [sku({ skuId: `s-${from + i}` })],
    })
  );
let client: QueryClient;
const permissions = (held: string[]): MyPermissions => ({
  roles: [],
  permissions: new Set(held),
  version: 'v',
  landingPath: null,
});
const mine = jest.mocked(userApi.getMyPermissions);
const load = jest.mocked(stocksClient.getStockSummaryByGroup);
const save = jest.mocked(saveStockWorkbook);
const state: StockListState = {
  warehouseId: 'w-1',
  search: '필',
  searchBy: 'name',
  queue: [],
  page: 3,
};
const one: StockTarget = {
  group: group(),
  sku: sku({ skuId: 's-1', skuCode: '0012', barcodes: ['0880123', '0990'] }),
};

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function renderMenu(over: Partial<Parameters<typeof ExportMenu>[0]> = {}) {
  return render(
    <ExportMenu
      state={state}
      settled
      picked={[]}
      showCost={false}
      canViewCost
      {...over}
    />,
    { wrapper: Providers }
  );
}

const openMenu = () =>
  userEvent.click(screen.getByRole('button', { name: /엑셀다운로드/ }));

beforeEach(() => {
  jest.clearAllMocks();
  client = new QueryClient();
  mine.mockResolvedValue(permissions(['inventory.cost.read']));
  load.mockResolvedValue(stockPage([group()], { total: 1 }));
});

describe('ExportMenu', () => {
  it('고른 것이 없으면 선택항목 다운로드가 꺼진다', async () => {
    renderMenu();
    await openMenu();

    expect(
      screen
        .getByRole('menuitem', { name: '선택항목 다운로드' })
        .getAttribute('aria-disabled')
    ).toBe('true');
    expect(
      screen
        .getByRole('menuitem', { name: '검색결과 전체 다운로드' })
        .getAttribute('aria-disabled')
    ).toBeNull();
  });

  it('선택항목은 서버를 부르지 않고 고른 줄로 만든다', async () => {
    renderMenu({ picked: [one] });
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '선택항목 다운로드' })
    );

    expect(load).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toHaveLength(1);
  });

  it('목록이 확정되지 않았으면 메뉴를 열 수 없다', () => {
    renderMenu({ settled: false });

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /엑셀다운로드/ })
        .disabled
    ).toBe(true);
  });

  it('전체 다운로드는 받는 동안 진행률을 보이고 꺼지며, 시작할 때의 조건으로 받는다', async () => {
    const resolvers: Array<(r: StockSummaryByGroupResponseDto) => void> = [];

    load.mockImplementation(
      () => new Promise((resolve) => resolvers.push(resolve))
    );

    const view = renderMenu();

    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    const busy = await screen.findByRole<HTMLButtonElement>('button', {
      name: /엑셀 만드는 중/,
    });

    expect(busy.disabled).toBe(true);
    expect(load.mock.calls[0][0]).toMatchObject({
      warehouseId: 'w-1',
      search: '필',
      searchBy: 'name',
      page: 1,
      limit: 100,
    });

    view.rerender(
      <ExportMenu
        state={{ ...state, search: '다른', warehouseId: 'w-2' }}
        settled
        picked={[]}
        showCost={false}
        canViewCost
      />
    );

    await act(async () =>
      resolvers[0](stockPage(many(1, 100), { total: 101 }))
    );
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', {
          name: '엑셀 만드는 중 50%',
        }).disabled
      ).toBe(true)
    );
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[1][0]).toMatchObject({
      warehouseId: 'w-1',
      search: '필',
      page: 2,
    });

    await act(async () =>
      resolvers[1](stockPage(many(101, 101), { total: 101 }))
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toHaveLength(101);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /엑셀다운로드/ })
        .disabled
    ).toBe(false);
  });

  it('결과가 0건이면 파일을 만들지 않고 안내한다', async () => {
    load.mockResolvedValue(stockPage([], { total: 0 }));
    renderMenu();
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
  });

  it('중간에 실패하면 파일을 만들지 않고 이유를 보인다', async () => {
    load
      .mockResolvedValueOnce(stockPage([group()], { total: 150 }))
      .mockRejectedValueOnce(new Error('boom'));
    renderMenu();
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /엑셀다운로드/ })
        .disabled
    ).toBe(false);
  });

  it('화면을 떠나면 파일을 내려 주지 않는다', async () => {
    let resolve: (r: StockSummaryByGroupResponseDto) => void = () => undefined;

    load.mockImplementation(() => new Promise((done) => (resolve = done)));

    const view = renderMenu();

    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );
    view.unmount();
    await act(async () => resolve(stockPage([group()], { total: 1 })));

    expect(save).not.toHaveBeenCalled();
  });
});

describe('ExportMenu 막기', () => {
  const menuItems = () => screen.queryAllByRole('menuitem');

  it('창고가 없으면 메뉴가 열리지 않고 요청도 저장도 없다', async () => {
    renderMenu({ state: { ...state, warehouseId: undefined } });
    await openMenu();

    expect(menuItems()).toHaveLength(0);
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('목록이 확정되지 않았으면 눌러도 메뉴가 열리지 않는다', async () => {
    renderMenu({ settled: false, picked: [one] });
    await openMenu();

    expect(menuItems()).toHaveLength(0);
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('받는 중에 다시 눌러도 요청이 늘지 않는다', async () => {
    load.mockImplementation(() => new Promise(() => undefined));
    renderMenu();
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );
    await userEvent.click(
      await screen.findByRole('button', { name: /엑셀 만드는 중/ })
    );

    expect(menuItems()).toHaveLength(0);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('메뉴를 연 채 확정이 풀리면 항목을 눌러도 아무것도 하지 않는다', async () => {
    const view = renderMenu({ picked: [one] });

    await openMenu();
    view.rerender(
      <ExportMenu
        state={state}
        settled={false}
        picked={[one]}
        showCost={false}
        canViewCost
      />
    );

    for (const item of menuItems()) {
      await userEvent.click(item);
    }

    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('ExportMenu 원가와 저장 실패', () => {
  const costOf = () => Object.keys(save.mock.calls[0][0][0]);

  it('선택항목은 원가 권한이 없으면 원가 칸이 없다', async () => {
    renderMenu({ picked: [one], showCost: false, canViewCost: false });
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '선택항목 다운로드' })
    );

    expect(costOf()).not.toContain('원가');
  });

  it('전체 다운로드는 저장 직전에 권한이 회수됐으면 원가 칸이 없다', async () => {
    let resolve: (r: StockSummaryByGroupResponseDto) => void = () => undefined;

    load.mockImplementation(() => new Promise((done) => (resolve = done)));

    const view = renderMenu();

    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );
    view.rerender(
      <ExportMenu
        state={state}
        settled
        picked={[]}
        showCost={false}
        canViewCost={false}
      />
    );
    await act(async () =>
      resolve(stockPage([group()], { total: 1, totalCostAmount: 10 }))
    );

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(costOf()).not.toContain('원가');
  });

  it('선택항목 저장이 던져도 오류 안내를 보인다', async () => {
    save.mockImplementationOnce(() => {
      throw new Error('저장 실패');
    });
    renderMenu({ picked: [one] });
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '선택항목 다운로드' })
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it('목록이 바뀐 오류는 그 문구를 그대로 보인다', async () => {
    load.mockResolvedValueOnce(stockPage([group()], { total: 101 }));
    renderMenu();
    await openMenu();
    await userEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '받는 동안 목록이 바뀌었어요. 다시 받아 주세요'
      )
    );
    expect(save).not.toHaveBeenCalled();
  });
});

describe('ExportMenu 저장 직전 권한', () => {
  const keys = () => Object.keys(save.mock.calls[0][0][0]);
  const pickedWithCost = { picked: [one], showCost: true };
  const choose = async (name: string) => {
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name }));
  };
  const watchPermissions = () => {
    client.setQueryData(
      authQueryKeys.myPermissions(),
      permissions(['inventory.cost.read'])
    );
    renderHook(() => useMyPermissions(), { wrapper: Providers });
  };

  it('선택 파일에 원가가 들어가면 저장 직전에 권한을 다시 읽어 원가를 넣는다', async () => {
    renderMenu(pickedWithCost);
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).toHaveBeenCalledTimes(1);
    expect(keys()).toContain('원가');
  });

  it('다시 읽은 권한에 원가가 없으면 원가를 뺀다', async () => {
    mine.mockResolvedValue(permissions(['inventory.stock.read']));
    renderMenu(pickedWithCost);
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(keys()).not.toContain('원가');
    expect(keys()).not.toContain('재고금액');
  });

  it('다시 읽기가 실패하면 원가를 빼고 저장한다', async () => {
    mine.mockRejectedValue(new Error('끊김'));
    renderMenu(pickedWithCost);
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(keys()).not.toContain('원가');
  });

  it('원가가 안 들어갈 파일은 권한을 다시 읽지 않는다', async () => {
    renderMenu({ picked: [one], showCost: false });
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).not.toHaveBeenCalled();
  });

  it('전체 다운로드도 저장 직전에 권한을 다시 읽어 원가를 정한다', async () => {
    mine.mockResolvedValue(permissions([]));
    load.mockResolvedValue(
      stockPage([group()], { total: 1, totalCostAmount: 10 })
    );
    renderMenu();
    await choose('검색결과 전체 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).toHaveBeenCalledTimes(1);
    expect(keys()).not.toContain('원가');
  });

  it('읽는 동안 다시 눌러도 한 번만 저장한다', async () => {
    let release: (value: MyPermissions) => void = () => undefined;

    mine.mockImplementation(() => new Promise((done) => (release = done)));
    renderMenu(pickedWithCost);
    await choose('선택항목 다운로드');
    await userEvent.click(
      screen.getByRole('button', { name: /엑셀 만드는 중/ })
    );

    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);

    await act(async () => release(permissions(['inventory.cost.read'])));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).toHaveBeenCalledTimes(1);
  });

  it('이미 진행 중인 옛 권한 조회가 있어도 새 요청의 결과로 원가를 뺀다', async () => {
    mine.mockResolvedValue(permissions([]));
    renderMenu(pickedWithCost);
    void client.fetchQuery({
      queryKey: authQueryKeys.myPermissions(),
      queryFn: () => new Promise<MyPermissions>(() => undefined),
    });
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).toHaveBeenCalledTimes(1);
    expect(keys()).not.toContain('원가');
  });

  it('권한 없음으로 읽히면 화면의 권한을 다시 읽고 저장은 기다리지 않는다', async () => {
    mine
      .mockResolvedValueOnce(permissions([]))
      .mockImplementation(() => new Promise(() => undefined));
    watchPermissions();
    renderMenu(pickedWithCost);
    await choose('선택항목 다운로드');

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mine).toHaveBeenCalledTimes(2);
    expect(keys()).not.toContain('원가');
    expect(keys()).not.toContain('재고금액');
  });

  it('화면을 떠난 뒤 온 권한 없음 응답은 최신 권한을 건드리지 않는다', async () => {
    let release: (value: MyPermissions) => void = () => undefined;

    mine.mockImplementation(() => new Promise((done) => (release = done)));
    watchPermissions();

    const view = renderMenu(pickedWithCost);

    await choose('선택항목 다운로드');
    view.unmount();

    const latest = {
      ...permissions(['inventory.cost.read']),
      version: 'v2',
    };

    act(() => {
      client.setQueryData(authQueryKeys.myPermissions(), latest);
    });
    await act(async () => release(permissions([])));

    expect(client.getQueryData(authQueryKeys.myPermissions())).toEqual(latest);
    expect(mine).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('응답이 안 오면 5초 뒤 원가 없이 한 번 저장하고 버튼이 다시 켜진다', async () => {
    jest.useFakeTimers();

    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

      mine.mockImplementation(() => new Promise(() => undefined));
      renderMenu(pickedWithCost);
      await user.click(screen.getByRole('button', { name: /엑셀다운로드/ }));
      await user.click(
        screen.getByRole('menuitem', { name: '선택항목 다운로드' })
      );

      expect(save).not.toHaveBeenCalled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(keys()).not.toContain('원가');
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: /엑셀다운로드/ })
          .disabled
      ).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('화면을 떠나면 대기 타이머가 남지 않는다', async () => {
    jest.useFakeTimers();

    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

      mine.mockImplementation(() => new Promise(() => undefined));

      const view = renderMenu(pickedWithCost);

      await user.click(screen.getByRole('button', { name: /엑셀다운로드/ }));
      await user.click(
        screen.getByRole('menuitem', { name: '선택항목 다운로드' })
      );
      view.unmount();

      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('읽는 동안 화면을 떠나면 저장하지 않는다', async () => {
    let release: (value: MyPermissions) => void = () => undefined;

    mine.mockImplementation(() => new Promise((done) => (release = done)));

    const view = renderMenu(pickedWithCost);

    await choose('선택항목 다운로드');
    view.unmount();
    await act(async () => release(permissions(['inventory.cost.read'])));

    expect(save).not.toHaveBeenCalled();
  });
});

describe('BarcodePrintButton', () => {
  it('고른 것이 없으면 안내만 하고 창을 열지 않는다', async () => {
    render(<BarcodePrintButton picked={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /바코드 인쇄/ }));

    expect(toast.error).toHaveBeenCalledWith(
      '먼저 인쇄할 상품을 선택해 주세요'
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('고른 옵션을 라벨 창에 넘긴다', async () => {
    render(<BarcodePrintButton picked={[one]} />);
    await userEvent.click(screen.getByRole('button', { name: /바코드 인쇄/ }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(labelDialog.mock.calls.at(-1)?.[0].skus).toEqual([
      { id: 's-1', code: '0012', name: '필튜브', barcode: '0880123' },
    ]);
  });

  it('바코드가 없으면 null 로 넘긴다', async () => {
    const none: StockTarget = { ...one, sku: sku({ skuId: 's-2' }) };

    render(<BarcodePrintButton picked={[none]} />);
    await userEvent.click(screen.getByRole('button', { name: /바코드 인쇄/ }));

    expect(labelDialog.mock.calls.at(-1)?.[0].skus[0].barcode).toBeNull();
  });
});
