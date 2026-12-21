import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  group,
  groupCalls,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';
import { ConflictError } from '../core/data/httpClient';
import { deleteReason, StockError } from './api';
import type { StockGroup } from './types';
import { saveTextFile } from '../core/hardware/saveTextFile';

vi.mock('../core/hardware/saveTextFile', () => ({
  saveTextFile: vi.fn(),
}));

const three = group({
  skus: [
    sku({ skuId: 'sku-p', skuName: '화이트', stockType: 'physical' }),
    sku({ skuId: 'sku-i', skuName: '블랙', stockType: 'infinite' }),
    sku({ skuId: 'sku-d', skuName: '레드', stockType: 'drop_shipped' }),
  ],
});

const reply =
  (data: StockGroup[] = [three], total = data.length) =>
  (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group')) {
      return page(data, total);
    }

    return {};
  };

const skuPuts = (calls: Call[]) =>
  calls.filter(
    (c) => c.method === 'PUT' && c.path.startsWith('/inventory/skus/')
  );

async function pickAllAndRun(name: string) {
  const view = renderStock(reply());
  await screen.findByText('화이트');

  fireEvent.click(
    screen.getByRole('checkbox', { name: '프로 엣지 반영구 디자인 펜슬 선택' })
  );
  fireEvent.click(
    screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
  );
  fireEvent.click(screen.getByRole('menuitem', { name }));

  return view;
}

describe('재고연동사용·미사용', () => {
  it('미사용은 실재고 옵션만 무제한으로 바꾸고 직배송은 건너뛴다', async () => {
    const { calls } = await pickAllAndRun('재고연동미사용');

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(within(box).getByText('1개 바꿨어요')).toBeInTheDocument();
    expect(within(box).getByText('1개는 건너뛰었어요')).toBeInTheDocument();
    expect(
      within(box).getByText(
        '프로 엣지 반영구 디자인 펜슬 · 레드 · 직배송·위탁 옵션은 바꾸지 않았어요'
      )
    ).toBeInTheDocument();
    expect(within(box).queryByText(/블랙/)).toBeNull();
    expect(skuPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/sku-p',
        body: { stockType: 'infinite' },
      }),
    ]);
  });

  it('사용은 무제한 옵션을 실재고로 바꾼다', async () => {
    const { calls } = await pickAllAndRun('재고연동사용');

    const box = await screen.findByRole('dialog', { name: '재고연동사용' });
    expect(within(box).getByText('1개 바꿨어요')).toBeInTheDocument();
    expect(skuPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/sku-i',
        body: { stockType: 'physical' },
      }),
    ]);
  });

  it('실패한 옵션은 이름과 이유를 보이고, 끝나면 목록을 다시 부른다', async () => {
    const { calls } = renderStock((call) => {
      if (call.method === 'PUT') {
        throw new Error('권한이 없어요');
      }

      return reply()(call);
    });
    await screen.findByText('화이트');
    const before = groupCalls(calls).length;

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '재고연동미사용' }));

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(within(box).getByText('0개 바꿨어요')).toBeInTheDocument();
    expect(within(box).getByText('1개는 못 했어요')).toBeInTheDocument();
    expect(
      within(box).getByText(/^프로 엣지 반영구 디자인 펜슬 · 화이트 · /)
    ).toBeInTheDocument();
    await waitFor(() => expect(groupCalls(calls).length).toBe(before + 1));

    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog', { name: '재고연동미사용' })).toBeNull();
  });

  it('아래 도구줄의 옵션 메뉴도 같은 항목이 켜진다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[1]
    );

    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동사용' })
    ).toBeEnabled();
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동미사용' })
    ).toBeEnabled();
  });

  it('목록을 다시 받기 전까지는 항목이 꺼져 있다', async () => {
    let release = () => {};
    let held = false;
    const { calls } = renderStock((call) => {
      if (held && call.path.startsWith('/inventory/stocks/summary/by-group')) {
        return new Promise((resolve) => {
          release = () => resolve(page([three]));
        });
      }

      if (call.method === 'PUT') {
        held = true;
      }

      return reply()(call);
    });
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '재고연동미사용' }));
    await waitFor(() => expect(skuPuts(calls)).toHaveLength(1));
    await waitFor(() => expect(groupCalls(calls).length).toBeGreaterThan(1));

    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    expect(
      screen.getByRole('menuitem', { name: '재고연동사용' })
    ).toBeDisabled();
    expect(screen.queryByRole('dialog', { name: '재고연동미사용' })).toBeNull();

    release();

    await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(
      screen.getByRole('menuitem', { name: '재고연동사용' })
    ).toBeEnabled();
  });

  it('2쪽으로 넘기면 1쪽에서 고른 옵션이 없어 항목이 꺼진다', async () => {
    const { calls } = renderStock(reply([three], 60));
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain('page=2')
    );
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );

    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동사용' })
    ).toBeDisabled();
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동미사용' })
    ).toBeDisabled();
  });
});

const pair = group({
  skus: [
    sku({ skuId: 'sku-a', skuName: '화이트' }),
    sku({ skuId: 'sku-b', skuName: '블랙' }),
  ],
});

const deletes = (calls: Call[]) =>
  calls.filter((c) => c.method === 'DELETE').map((c) => c.path);

const membersOf = (g: StockGroup) => ({
  members: g.skus.map((x) => ({ id: x.skuId, name: x.skuName })),
});

function renderDelete(
  fail: (path: string) => unknown = () => undefined,
  data: StockGroup[] = [pair],
  members: StockGroup = data[0]
) {
  return renderStock((call) => {
    if (call.path.endsWith('/members')) {
      return membersOf(members);
    }

    if (call.method === 'DELETE') {
      const err = fail(call.path);

      if (err) {
        throw err;
      }

      return {};
    }

    return reply(data)(call);
  });
}

function openMenu(menu: string, name: string) {
  fireEvent.click(
    screen.getAllByRole('button', { name: new RegExp(`^${menu}`) })[0]
  );
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

describe('상품 삭제·옵션삭제', () => {
  it('옵션삭제는 확인 뒤 하나씩 지우고 못 지운 이유를 보인다', async () => {
    const { calls } = renderDelete((path) =>
      path.endsWith('sku-b')
        ? new ConflictError(
            'Cannot delete SKU x: Used in 1 product matching(s)'
          )
        : undefined
    );
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '블랙 선택' }));
    openMenu('선택된 옵션 설정', '옵션삭제');

    const ask = screen.getByRole('dialog', { name: '옵션삭제' });
    expect(within(ask).getByText('옵션 2개를 지울까요?')).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: '지우기' }));

    const box = await screen.findByText('1개 지웠어요');
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
    ]);
    expect(
      within(box.closest('[role="dialog"]') as HTMLElement).getByText(
        /블랙 · 쇼핑몰 상품에 연결돼 있어요$/
      )
    ).toBeInTheDocument();
  });

  it('취소하면 아무것도 지우지 않는다', async () => {
    const { calls } = renderDelete();
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openMenu('선택된 옵션 설정', '옵션삭제');
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '옵션삭제' })).getByRole(
        'button',
        { name: '취소' }
      )
    );

    expect(screen.queryByRole('dialog', { name: '옵션삭제' })).toBeNull();
    expect(deletes(calls)).toEqual([]);
  });

  it('상품 삭제는 그 상품의 옵션을 전부 지운 뒤 상품을 지운다', async () => {
    const { calls } = renderDelete();
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openMenu('선택된 상품 설정', '상품 삭제');

    const ask = await screen.findByRole('dialog', { name: '상품 삭제' });
    expect(
      within(ask).getByText('상품 1개(옵션 2개)를 지울까요?')
    ).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: '지우기' }));

    await screen.findByText('2개 지웠어요');
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
      '/inventory/sku-groups/g-1',
    ]);
  });

  it('옵션 하나라도 못 지우면 상품은 지우지 않는다', async () => {
    const { calls } = renderDelete((path) =>
      path.endsWith('sku-a')
        ? new ConflictError('Cannot delete SKU x: Has active stock of 3 units')
        : undefined
    );
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openMenu('선택된 상품 설정', '상품 삭제');
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '상품 삭제' })
      ).getByRole('button', { name: '지우기' })
    );

    await screen.findByText('1개 지웠어요');
    expect(
      screen.getByText(/화이트 · 재고가 남아 있어요$/)
    ).toBeInTheDocument();
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
    ]);
  });

  it('상품 그룹이 없으면 옵션만 지운다', async () => {
    const { calls } = renderDelete(
      () => undefined,
      [{ ...pair, groupId: null }]
    );
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openMenu('선택된 상품 설정', '상품 삭제');
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '상품 삭제' })
      ).getByRole('button', { name: '지우기' })
    );

    await screen.findByText('2개 지웠어요');
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
    ]);
  });
});

describe('상품 삭제가 검색에 가린 옵션까지 본다', () => {
  const visible = group({ skus: [sku({ skuId: 'sku-a', skuName: '화이트' })] });

  async function askDelete(fail?: (path: string) => unknown) {
    const view = renderDelete(fail, [visible], pair);
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openMenu('선택된 상품 설정', '상품 삭제');

    const ask = await screen.findByRole('dialog', { name: '상품 삭제' });

    return { ...view, ask };
  }

  it('목록에 안 보이는 옵션까지 세고 지운 뒤 상품을 지운다', async () => {
    const { calls, ask } = await askDelete();

    expect(
      within(ask).getByText('상품 1개(옵션 2개)를 지울까요?')
    ).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: '지우기' }));

    await screen.findByText('2개 지웠어요');
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
      '/inventory/sku-groups/g-1',
    ]);
  });

  it('숨은 옵션을 못 지우면 상품은 지우지 않는다', async () => {
    const { calls, ask } = await askDelete((path) =>
      path.endsWith('sku-b')
        ? new ConflictError('Cannot delete SKU x: Has 1 active reservation(s)')
        : undefined
    );

    fireEvent.click(within(ask).getByRole('button', { name: '지우기' }));

    await screen.findByText('1개 지웠어요');
    expect(screen.getByText(/블랙 · 주문 예약이 있어요$/)).toBeInTheDocument();
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
    ]);
  });
});

describe('지운 옵션은 선택에서 뺀다', () => {
  it('둘 중 하나를 지우면 선택 수가 1로 준다', async () => {
    renderDelete((path) =>
      path.endsWith('sku-b')
        ? new ConflictError('Cannot delete SKU x: Has active stock of 2 units')
        : undefined
    );
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '블랙 선택' }));
    openMenu('선택된 옵션 설정', '옵션삭제');
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '옵션삭제' })).getByRole(
        'button',
        { name: '지우기' }
      )
    );

    const box = await screen.findByRole('dialog', { name: '옵션삭제' });
    await within(box).findByText('1개 지웠어요');
    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));

    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    expect(screen.getByText('옵션 1개 선택됨')).toBeInTheDocument();
  });
});

describe('deleteReason', () => {
  it('서버 거절 문구를 현장 문구로 바꾼다', () => {
    expect(deleteReason(new ConflictError('Has 2 active reservation(s)'))).toBe(
      '주문 예약이 있어요'
    );
    expect(deleteReason(new StockError('그대로'))).toBe('그대로');
  });
});

describe('엑셀 다운로드', () => {
  const saved = vi.mocked(saveTextFile);
  const bigCalls = (calls: Call[]) =>
    groupCalls(calls).filter((c) => c.path.includes('limit=100'));

  beforeEach(() => {
    saved.mockReset();
    saved.mockResolvedValue(true);
  });

  const many = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) =>
      group({
        groupId: `g-${from + i}`,
        groupName: `상품 ${from + i}`,
        skus: [sku({ skuId: `s-${from + i}`, skuName: `옵션 ${from + i}` })],
      })
    );

  const pageOf = (call: Call) =>
    Number(new URLSearchParams(call.path.split('?')[1]).get('page'));

  const shelf =
    (
      total: number,
      opts: {
        data?: (at: number) => StockGroup[];
        total?: (at: number) => number;
      } = {}
    ) =>
    (call: Call) => {
      if (!call.path.includes('limit=100')) {
        return reply([three], total)(call);
      }

      const at = pageOf(call);
      const from = (at - 1) * 100;
      const data = opts.data?.(at) ?? many(Math.min(100, total - from), from);

      return page(data, opts.total?.(at) ?? total);
    };

  const downloadAll = async () => {
    await screen.findByText('화이트');
    openDownload();
    fireEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );
  };

  const CHANGED = '목록이 바뀌어 엑셀을 만들지 못했어요. 다시 시도해 주세요';

  const openDownload = () =>
    fireEvent.click(screen.getByRole('button', { name: /^엑셀 다운로드/ }));

  it('검색결과 전체는 100개씩 끝 쪽까지 받아 한 번에 저장한다', async () => {
    const { calls } = renderStock(shelf(150));
    await downloadAll();

    expect(await screen.findByText('엑셀로 저장했어요')).toBeInTheDocument();
    const pages = bigCalls(calls).map((c) => c.path);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('page=1&limit=100');
    expect(pages[1]).toContain('page=2&limit=100');
    expect(pages[0]).toContain('warehouseId=w-1');
    expect(pages[0]).toContain('sort=registered_asc');
    expect(saved).toHaveBeenCalledTimes(1);

    const [name, text] = saved.mock.calls[0];
    expect(name).toMatch(/^재고현황_부천 물류창고_\d{8}-\d{4}\.csv$/);
    expect(text.split('\r\n')).toHaveLength(150 + 1);
  });

  it('받는 중에 상품 수가 바뀌면 저장하지 않는다', async () => {
    renderStock(shelf(150, { total: (at) => (at === 2 ? 151 : 150) }));
    await downloadAll();

    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
  });

  it('쪽 사이에 겹친 상품은 한 번만 쓴다', async () => {
    renderStock(
      shelf(101, {
        data: (at) =>
          at === 1 ? many(100) : [...many(1, 99), ...many(1, 100)],
      })
    );
    await downloadAll();

    expect(await screen.findByText('엑셀로 저장했어요')).toBeInTheDocument();
    const lines = saved.mock.calls[0][1].split('\r\n');
    expect(lines).toHaveLength(101 + 1);
    expect(lines.filter((l) => l.startsWith('상품 99,'))).toHaveLength(1);
  });

  it('겹쳐서 모은 상품 수가 모자라면 저장하지 않는다', async () => {
    renderStock(
      shelf(101, { data: (at) => (at === 1 ? many(100) : many(1, 99)) })
    );
    await downloadAll();

    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
  });

  it('한 쪽이라도 못 받으면 저장 창을 띄우지 않는다', async () => {
    renderStock((call) => {
      if (call.path.includes('page=2&limit=100')) {
        throw new Error('서버 오류 (500)');
      }

      return shelf(150)(call);
    });
    await downloadAll();

    expect(
      await screen.findByText('엑셀을 만들지 못했어요. 다시 시도해 주세요')
    ).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
  });

  it('받는 동안은 쪽 수를 보이고 다시 누를 수 없다', async () => {
    let release = () => {};
    const { calls } = renderStock((call) => {
      if (call.path.includes('page=1&limit=100')) {
        return new Promise((resolve) => {
          release = () => resolve(shelf(150)(call));
        });
      }

      return shelf(150)(call);
    });
    await screen.findByText('화이트');

    openDownload();
    fireEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    const busy = await screen.findByRole('button', { name: /^받는 중 1\/2/ });
    fireEvent.click(busy);
    expect(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    ).toBeDisabled();

    release();
    expect(await screen.findByText('엑셀로 저장했어요')).toBeInTheDocument();
    expect(bigCalls(calls)).toHaveLength(2);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('저장 창을 닫으면 아무 문구도 띄우지 않는다', async () => {
    saved.mockResolvedValue(false);
    renderStock(reply());
    await screen.findByText('화이트');

    openDownload();
    fireEvent.click(
      screen.getByRole('menuitem', { name: '검색결과 전체 다운로드' })
    );

    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^엑셀 다운로드/ })
      ).toBeInTheDocument()
    );
    expect(screen.queryByText('엑셀로 저장했어요')).toBeNull();
    expect(screen.queryByText(/만들지 못했어요/)).toBeNull();
  });

  it('선택항목은 고른 옵션만 저장하고 고른 게 없으면 꺼져 있다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');

    openDownload();
    expect(
      screen.getByRole('menuitem', { name: '선택항목 다운로드' })
    ).toBeDisabled();
    openDownload();

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    openDownload();
    fireEvent.click(
      screen.getByRole('menuitem', { name: '선택항목 다운로드' })
    );

    expect(await screen.findByText('엑셀로 저장했어요')).toBeInTheDocument();
    const [, text] = saved.mock.calls[0];
    const lines = text.split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('화이트');
    expect(bigCalls(calls)).toHaveLength(0);
  });
});
