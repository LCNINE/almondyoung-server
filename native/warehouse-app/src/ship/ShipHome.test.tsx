import 'fake-indexeddb/auto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { SessionProvider } from '../app/session-context';
import { WarehouseProvider } from '../app/warehouse-context';
import type { Session } from '../core/auth/session';
import { createMemoryPrefs } from '../core/data/devicePrefs';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { ShipHome } from './ShipHome';

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

function setup() {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: ShipHome,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock',
        component: () => <p>재고 화면</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <SessionProvider session={session}>
      <WarehouseProvider prefs={createMemoryPrefs()}>
        <ScanProvider>
          <RouterProvider router={router as never} />
        </ScanProvider>
      </WarehouseProvider>
    </SessionProvider>
  );

  return router;
}

describe('첫 메뉴', () => {
  it('2. 입고를 누르면 재고관리 화면으로 간다', async () => {
    const router = setup();

    fireEvent.click(await screen.findByRole('button', { name: /입고/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/stock'));
  });
});
