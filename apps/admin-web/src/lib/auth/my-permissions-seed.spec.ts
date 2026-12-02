import { QueryClient, hydrate } from '@tanstack/react-query';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import type { MyPermissions } from './my-permissions';
import { MY_PERMISSIONS_SEEDED_KEY, myPermissionsSeed } from './my-permissions-seed';

const value: MyPermissions = {
  roles: [{ name: 'admin', displayName: '관리자' }],
  permissions: new Set(['order.order.read', 'order.order.write']),
  version: 'v1',
  landingPath: null,
};

describe('myPermissionsSeed', () => {
  it('fills the browser cache with what the server already fetched, keeping when it was fetched', () => {
    const client = new QueryClient();
    hydrate(client, myPermissionsSeed(value, 1_000));
    expect(client.getQueryData<MyPermissions>(authQueryKeys.myPermissions())?.permissions.has('order.order.write')).toBe(true);
    expect(client.getQueryState(authQueryKeys.myPermissions())?.dataUpdatedAt).toBe(1_000);
  });

  it('서버가 넣었다는 표시를 함께 실어 첫 hydrate 판정이 서버 HTML 과 같은 입력을 쓰게 한다', () => {
    const client = new QueryClient();
    expect(client.getQueryData(MY_PERMISSIONS_SEEDED_KEY)).toBeUndefined();
    hydrate(client, myPermissionsSeed(value, 1_000));
    expect(client.getQueryData(MY_PERMISSIONS_SEEDED_KEY)).toBe(true);
  });

  it('never replaces a newer copy the browser already has', () => {
    const client = new QueryClient();
    const newer: MyPermissions = { ...value, permissions: new Set(['order.order.read']), version: 'v2' };
    client.setQueryData(authQueryKeys.myPermissions(), newer, { updatedAt: 5_000 });
    hydrate(client, myPermissionsSeed(value, 1_000));
    expect(client.getQueryData<MyPermissions>(authQueryKeys.myPermissions())?.version).toBe('v2');
  });
});
