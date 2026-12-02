import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MyPermissions } from '@/lib/auth/my-permissions';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import { useCan } from './use-permission';

function Probe() {
  const state = useCan(['inventory.stock.read']);
  return createElement('span', null, state.status === 'ready' ? String(state.allowed) : state.status);
}

function serverRender(client: QueryClient) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
}

describe('useCan 서버 렌더', () => {
  it('캐시에 있는 권한으로 그린다 — 서버가 넣었다는 표시가 없어도 서버 HTML 은 캐시 그대로다', () => {
    const client = new QueryClient();
    const value: MyPermissions = { roles: [], permissions: new Set(['inventory.stock.read']), version: 'v1', landingPath: null };
    client.setQueryData(authQueryKeys.myPermissions(), value);
    expect(serverRender(client)).toBe('<span>true</span>');
  });

  it('권한이 없으면 확인 중으로 그린다', () => {
    expect(serverRender(new QueryClient())).toBe('<span>loading</span>');
  });
});
