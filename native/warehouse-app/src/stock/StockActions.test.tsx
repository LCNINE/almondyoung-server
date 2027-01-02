import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
  it('미사용은 고른 옵션 전부에 보내고 직배송은 건너뛴다', async () => {
    const { calls } = await pickAllAndRun('재고연동미사용');

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(within(box).getByText('2개 바꿨어요')).toBeInTheDocument();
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
      expect.objectContaining({
        path: '/inventory/skus/sku-i',
        body: { stockType: 'infinite' },
      }),
    ]);
  });

  it('사용은 목록에 보이는 값과 상관없이 고른 옵션 전부를 실재고로 보낸다', async () => {
    const { calls } = await pickAllAndRun('재고연동사용');

    const box = await screen.findByRole('dialog', { name: '재고연동사용' });
    expect(within(box).getByText('2개 바꿨어요')).toBeInTheDocument();
    expect(skuPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/sku-p',
        body: { stockType: 'physical' },
      }),
      expect.objectContaining({
        path: '/inventory/skus/sku-i',
        body: { stockType: 'physical' },
      }),
    ]);
  });

  it('목록을 다시 받다 실패하면 쓰기 메뉴를 끈다', async () => {
    let failing = false;
    renderStock((call) => {
      if (
        failing &&
        call.path.startsWith('/inventory/stocks/summary/by-group')
      ) {
        throw new Error('목록을 못 받았어요');
      }

      if (call.method === 'PUT') {
        failing = true;
      }

      return reply()(call);
    });
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '재고연동미사용' }));

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));
    await screen.findByRole('alert');

    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    expect(
      screen.getByRole('menuitem', { name: '재고연동사용' })
    ).toBeDisabled();
    expect(
      screen.getByRole('menuitem', { name: '재고연동미사용' })
    ).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '옵션삭제' })).toBeDisabled();

    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 상품 설정/ })[0]
    );
    expect(screen.getByRole('menuitem', { name: '상품 삭제' })).toBeDisabled();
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
      '/inventory/sku-groups/g-1?requireEmpty=true',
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

  it('그 사이 옵션이 남아 상품을 못 지우면 결과 창에 이유를 보인다', async () => {
    const { calls } = renderDelete((path) =>
      path.startsWith('/inventory/sku-groups/')
        ? new ConflictError(
            '옵션이 남아 있어 상품을 지우지 않았어요',
            'SKU_GROUP_NOT_EMPTY'
          )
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

    await screen.findByText('2개 지웠어요');
    expect(
      screen.getByText(
        /프로 엣지 반영구 디자인 펜슬 · 옵션이 남아 있어 상품을 지우지 않았어요$/
      )
    ).toBeInTheDocument();
    expect(deletes(calls)).toEqual([
      '/inventory/skus/sku-a',
      '/inventory/skus/sku-b',
      '/inventory/sku-groups/g-1?requireEmpty=true',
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
      '/inventory/sku-groups/g-1?requireEmpty=true',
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
    expect(
      deleteReason(new ConflictError('group not empty', 'SKU_GROUP_NOT_EMPTY'))
    ).toBe('옵션이 남아 있어 상품을 지우지 않았어요');
  });
});
