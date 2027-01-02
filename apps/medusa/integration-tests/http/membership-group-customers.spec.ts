import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import jwt from 'jsonwebtoken';

jest.setTimeout(180 * 1000);

/**
 * channel-adapter 의 `MedusaClient.listCustomersInGroup` 이 부르는 모양 그대로 고객 목록을 읽는다 (#481).
 * 이 응답으로 멤버십 그룹에서 뺄 회원을 고르므로, 그룹 필터·쪽 나누기·`groups.id` 가 Medusa 를 올린 뒤에도 같아야 한다.
 */
medusaIntegrationTestRunner({
  inApp: true,
  testSuite: ({ api, getContainer }) => {
    it('그룹에 든 고객만 회원번호·소속과 함께 쪽을 나눠 준다', async () => {
      const container = getContainer();
      const config = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE) as any;
      const [user] = await container.resolve(Modules.USER).createUsers([{ email: 'admin@group-list.test' }]);
      const token = jwt.sign(
        { actor_id: user.id, actor_type: 'user', auth_identity_id: 'a', app_metadata: { user_id: user.id } },
        config.projectConfig.http.jwtSecret,
      );
      const customerModule = container.resolve(Modules.CUSTOMER);
      const [group, other] = await customerModule.createCustomerGroups([{ name: 'membership' }, { name: 'other' }]);
      const customers = await customerModule.createCustomers(
        [1, 2, 3, 4, 5].map((n) => ({ email: `c${n}@group-list.test`, metadata: { almond_user_id: `user-${n}` } })),
      );
      const add = (index: number, groupId: string) =>
        customerModule.addCustomerToGroup({ customer_id: customers[index].id, customer_group_id: groupId });
      await add(0, group.id);
      await add(1, group.id);
      await add(1, other.id);
      await add(2, group.id);
      await add(3, other.id);

      const page = async (offset: number) => {
        const params = new URLSearchParams({
          groups: group.id,
          fields: 'id,metadata,groups.id',
          order: 'id',
          limit: '2',
          offset: String(offset),
        });
        const res = await api.get(`/admin/customers?${params}`, { headers: { authorization: `Bearer ${token}` } });
        return res.data as {
          count: number;
          customers: { id: string; metadata: { almond_user_id: string }; groups: { id: string }[] }[];
        };
      };
      const first = await page(0);
      const second = await page(2);

      expect([first.count, second.count]).toEqual([3, 3]);
      const rows = [...first.customers, ...second.customers];
      expect(rows.map((c) => c.metadata.almond_user_id).sort()).toEqual(['user-1', 'user-2', 'user-3']);
      for (const c of rows) expect(c.groups.map((g) => g.id)).toContain(group.id);
    });
  },
});
