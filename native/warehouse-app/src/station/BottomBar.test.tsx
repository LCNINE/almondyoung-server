import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { BottomBar, type BarPanelKey } from './BottomBar';
import type { WorkCounts } from './work/workCounts';

const EMPTY: WorkCounts = {
  outbound: null,
  inbound: null,
  putaway: null,
  returns: null,
  attention: null,
  putawayMore: false,
  returnsMore: false,
};

function renderBar(opts: {
  path: string;
  counts: WorkCounts;
  open?: BarPanelKey | null;
  onToggle?: (panel: BarPanelKey) => void;
  warehouseName?: string | null;
  workerName?: string | null;
  trouble?: boolean;
}) {
  const root = createRootRoute({
    component: () => (
      <BottomBar
        counts={opts.counts}
        open={opts.open ?? null}
        onToggle={opts.onToggle ?? vi.fn()}
        warehouseName={opts.warehouseName ?? null}
        workerName={opts.workerName ?? null}
        trouble={opts.trouble ?? false}
      />
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: [opts.path] }),
  });
  const user = userEvent.setup();
  render(<RouterProvider router={router} />);

  return { user };
}

describe('BottomBar', () => {
  it('다섯 일과 남은 수, 켜진 일을 보인다', async () => {
    renderBar({
      path: '/putaway',
      counts: {
        ...EMPTY,
        outbound: 9,
        inbound: 4,
        putaway: 50,
        returns: 5,
        attention: [],
      },
    });
    const nav = await screen.findByRole('navigation', { name: '작업' });

    expect(within(nav).getByRole('link', { name: '출고 9' })).toHaveAttribute(
      'href',
      '/outbound'
    );
    expect(within(nav).getByRole('link', { name: '적치 50' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      within(nav).getByRole('link', { name: '출고 9' })
    ).not.toHaveAttribute('aria-current');
    expect(within(nav).getByRole('link', { name: '찾기' })).toHaveAttribute(
      'href',
      '/inventory'
    );
  });

  it('목록이 잘려 더 있으면 숫자 뒤에 + 를 붙인다', async () => {
    renderBar({
      path: '/outbound',
      counts: {
        ...EMPTY,
        putaway: 200,
        putawayMore: true,
        returns: 100,
        returnsMore: true,
      },
    });

    expect(
      await screen.findByRole('link', { name: '적치 200+' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '반품 100+' })).toBeInTheDocument();
  });

  it.each(['/putaway/location-labels', '/inventory/manufacture/s-1', '/stocktaking'])(
    '%s 에서는 어느 일도 켜지 않는다',
    async (path) => {
      renderBar({ path, counts: EMPTY });
      const nav = await screen.findByRole('navigation', { name: '작업' });

      for (const link of within(nav).getAllByRole('link'))
        expect(link).not.toHaveAttribute('aria-current');
    }
  );

  it('설정 버튼 글자는 창고 이름을 자르지 않는다', async () => {
    renderBar({
      path: '/outbound',
      counts: EMPTY,
      warehouseName: '부천 · 확인할 것 있음 창고',
      workerName: '정중식',
    });

    expect(
      await screen.findByText('설정 · 부천 · 확인할 것 있음 창고 · 정중식')
    ).toBeInTheDocument();
  });

  it('숫자를 모르면 이름만 보인다', async () => {
    renderBar({ path: '/outbound', counts: EMPTY });

    expect(
      await screen.findByRole('link', { name: '출고' })
    ).toBeInTheDocument();
  });

  it('먼저 볼 것은 건수와 함께, 모르면 건수 없이', async () => {
    renderBar({
      path: '/outbound',
      counts: { ...EMPTY, attention: [{ kind: 'refill', count: 2 }] },
    });

    expect(
      await screen.findByRole('button', { name: '먼저 볼 것 1' })
    ).toBeInTheDocument();
  });

  it('먼저 볼 것을 모르면 이름만', async () => {
    renderBar({ path: '/outbound', counts: EMPTY });

    expect(
      await screen.findByRole('button', { name: '먼저 볼 것' })
    ).toBeInTheDocument();
  });

  it('세 버튼은 onToggle 로 창을 연다', async () => {
    const onToggle = vi.fn();
    const { user } = renderBar({
      path: '/outbound',
      counts: EMPTY,
      onToggle,
      warehouseName: '부천 물류창고',
      workerName: '정중식',
    });

    await user.click(
      await screen.findByRole('button', {
        name: '설정 · 부천 물류창고 · 정중식',
      })
    );
    await user.click(screen.getByRole('button', { name: '더 보기' }));

    expect(onToggle.mock.calls).toEqual([['settings'], ['more']]);
  });

  it('열린 창의 버튼은 펼쳐짐으로 표시한다', async () => {
    renderBar({ path: '/outbound', counts: EMPTY, open: 'more' });

    expect(
      await screen.findByRole('button', { name: '더 보기' })
    ).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '먼저 볼 것' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('창고가 없으면 창고를 고르라고, 확인할 것이 있으면 그렇게 적는다', async () => {
    renderBar({ path: '/outbound', counts: EMPTY, trouble: true });

    expect(
      await screen.findByRole('button', {
        name: '설정 · 창고를 고르세요 · 확인할 것 있음',
      })
    ).toBeInTheDocument();
  });
});
