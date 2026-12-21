/**
 * @jest-environment jsdom
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { StockSummaryByGroupResponseDto } from '@/lib/types/dto/inventory';
import { group, sku, stockPage } from '../../utils/__fixtures__/stock';
import type { StockTarget } from '../../utils/selection';
import { saveStockWorkbook } from '../../utils/stock-export';
import type { StockListState } from '../../utils/stock-query';
import { BarcodePrintButton, ExportMenu } from './export-menu';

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

function renderMenu(over: Partial<Parameters<typeof ExportMenu>[0]> = {}) {
  return render(
    <ExportMenu state={state} settled picked={[]} showCost={false} {...over} />
  );
}

const openMenu = () =>
  userEvent.click(screen.getByRole('button', { name: /엑셀다운로드/ }));

beforeEach(() => {
  jest.clearAllMocks();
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
      />
    );

    await act(async () => resolvers[0](stockPage([group()], { total: 150 })));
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
      resolvers[1](
        stockPage([group({ groupId: 'g-2', skus: [sku({ skuId: 's-9' })] })], {
          total: 150,
        })
      )
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toHaveLength(2);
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
