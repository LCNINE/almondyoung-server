import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { MobileTabBar } from './MobileTabBar';
import type { WorkCounts } from './work/workCounts';

const COUNTS: WorkCounts = {
  outbound: 9,
  inbound: 4,
  putaway: 50,
  returns: 5,
  attention: null,
  putawayMore: true,
  returnsMore: false,
};

function renderBar(path: string) {
  const root = createRootRoute({
    component: () => <MobileTabBar counts={COUNTS} />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
}

describe('MobileTabBar', () => {
  it('다섯 일과 남은 수, 지금 일을 보인다', async () => {
    renderBar('/putaway');

    const nav = await screen.findByRole('navigation', { name: '작업' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      '출고9',
      '입고4',
      '적치50+',
      '반품5',
      '찾기',
    ]);
    expect(within(nav).getByRole('link', { name: /적치/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(within(nav).getByRole('link', { name: /출고/ })).not.toHaveAttribute(
      'aria-current'
    );
  });
});
