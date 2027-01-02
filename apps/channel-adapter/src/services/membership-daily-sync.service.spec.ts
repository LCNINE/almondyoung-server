import { MembershipMedusaSyncService } from '../adapters/medusa/membership-medusa-sync.service';
import { MembershipDailySyncService } from './membership-daily-sync.service';

describe('MembershipDailySyncService.removeEndedMembersFromGroup', () => {
  const GROUP_ID = 'cusgroup_test';
  const member = (n: number) => ({ customerId: `cus_${n}`, userId: `user-${n}` });
  const members = (count: number) => Array.from({ length: count }, (_, n) => member(n));
  const userIds = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => `user-${from + n}`);

  function createService(params: {
    group: { customerId: string; userId: string | null }[];
    holders: string[] | Error;
    /** 빼기 직전에 한 사람씩 다시 물었을 때의 답. 없으면 holders 와 같다 */
    holdersAtRemoval?: string[];
  }) {
    const medusaClient = {
      listCustomersInGroup: jest.fn().mockResolvedValue(params.group),
      removeCustomerFromGroup: jest.fn().mockResolvedValue(undefined),
      refreshCustomerCartPrices: jest.fn().mockResolvedValue(undefined),
    };
    const membershipServiceClient = {
      getCurrentHolderUserIds: jest.fn((asked?: string[]) => {
        if (params.holders instanceof Error) return Promise.reject(params.holders);
        if (!asked) return Promise.resolve(params.holders);
        const now = params.holdersAtRemoval ?? params.holders;
        return Promise.resolve(asked.filter((id) => now.includes(id)));
      }),
    };
    const sync = new MembershipMedusaSyncService(
      medusaClient as never,
      { trackEffect: jest.fn().mockResolvedValue(undefined) } as never,
      membershipServiceClient as never,
    );
    const service = new MembershipDailySyncService({} as never, {} as never, membershipServiceClient as never, sync);
    const removed = () => medusaClient.removeCustomerFromGroup.mock.calls.map((call: unknown[]) => call[0]);
    return { service, medusaClient, removed };
  }

  beforeEach(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = GROUP_ID;
  });

  it('이용권이 끝난 회원만 그룹에서 빼고 장바구니 가격을 다시 계산한다', async () => {
    const { service, medusaClient, removed } = createService({ group: members(3), holders: ['user-0', 'user-2'] });

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual(['cus_1']);
    expect(medusaClient.removeCustomerFromGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
    expect(medusaClient.refreshCustomerCartPrices).toHaveBeenCalledWith('cus_1');
  });

  it('회원번호가 없는 고객은 판정할 수 없으므로 두고 간다', async () => {
    const { service, removed } = createService({
      group: [member(0), { customerId: 'cus_x', userId: null }],
      holders: ['user-0'],
    });

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual([]);
  });

  it('목록을 읽은 뒤 다시 가입한 회원은 빼지 않는다', async () => {
    const { service, removed } = createService({
      group: members(2),
      holders: ['user-0'],
      holdersAtRemoval: ['user-0', 'user-1'],
    });

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual([]);
  });

  it('이용권을 가진 회원이 한 명도 없다는 답은 믿지 않고 아무도 빼지 않는다', async () => {
    const { service, removed } = createService({ group: members(3), holders: [] });

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual([]);
  });

  it('뺄 사람이 그룹의 10%를 넘으면 아무도 빼지 않는다', async () => {
    const { service, removed } = createService({ group: members(300), holders: userIds(31, 300) });

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual([]);
  });

  it('membership 이 답하지 않으면 아무도 빼지 않고 끝낸다', async () => {
    const { service, removed } = createService({ group: members(3), holders: new Error('membership down') });

    await expect(service.removeEndedMembersFromGroup()).resolves.toBeUndefined();

    expect(removed()).toEqual([]);
  });

  it('한 명이 실패해도 나머지는 뺀다', async () => {
    const { service, medusaClient, removed } = createService({ group: members(3), holders: ['user-0'] });
    medusaClient.removeCustomerFromGroup.mockRejectedValueOnce(new Error('medusa 5xx'));

    await service.removeEndedMembersFromGroup();

    expect(removed()).toEqual(['cus_1', 'cus_2']);
  });
});
