import { MembershipMedusaSyncService } from './membership-medusa-sync.service';
import { SlowRetryInboxError } from './slow-retry.error';
import type { MembershipStatusChangedPayload } from '@packages/event-contracts/streams/membership.stream';

describe('MembershipMedusaSyncService.handleMembershipStatusChanged', () => {
  const GROUP_ID = 'cusgroup_test';
  const USER_ID = 'user-1';

  function createService(params?: {
    byAlmondUserId?: { id: string; email: string } | null;
    byEmail?: { id: string; email: string } | null;
    /** SSOT 가 이 사용자를 아직 활성으로 보는지 */
    ssotActive?: boolean;
    ssotError?: Error;
  }) {
    const medusaClient = {
      findCustomerByAlmondUserId: jest.fn().mockResolvedValue(params?.byAlmondUserId ?? null),
      findCustomerByEmail: jest.fn().mockResolvedValue(params?.byEmail ?? null),
      addCustomerToGroup: jest.fn().mockResolvedValue(undefined),
      removeCustomerFromGroup: jest.fn().mockResolvedValue(undefined),
      updateCustomerMetadata: jest.fn().mockResolvedValue(undefined),
      clearCustomerMetadataKey: jest.fn().mockResolvedValue(undefined),
      refreshCustomerCartPrices: jest.fn(),
      issuePromotionsByTrigger: jest.fn().mockResolvedValue(undefined),
    };
    const eventTracking = { trackEffect: jest.fn().mockResolvedValue(undefined) };
    const membershipServiceClient = {
      getActiveUserIds: params?.ssotError
        ? jest.fn().mockRejectedValue(params.ssotError)
        : jest.fn().mockResolvedValue(params?.ssotActive ? [USER_ID] : []),
    };
    const service = new MembershipMedusaSyncService(
      medusaClient as any,
      eventTracking as any,
      membershipServiceClient as any,
    );
    return { service, medusaClient, membershipServiceClient };
  }

  const event = (email?: string): MembershipStatusChangedPayload =>
    ({
      userId: USER_ID,
      email,
      status: 'ACTIVE',
      occurredAt: '2026-07-20T08:43:39.000Z',
    }) as MembershipStatusChangedPayload;

  beforeEach(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = GROUP_ID;
  });

  it('이메일이 드리프트해도 almond_user_id 매칭 고객을 그룹에 추가한다', async () => {
    // user-service 이메일(cafe24 이관 등)과 Medusa 고객 이메일이 갈린 상태.
    // email fallback 은 아무도 못 찾지만, almond_user_id 매칭은 유효하다.
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'medusa@example.com' },
      byEmail: null,
      ssotActive: true,
    });

    const result = await service.handleMembershipStatusChanged(event('userservice@example.com'));

    expect(medusaClient.addCustomerToGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
    expect(result.success).toBe(true);
    // 유령이 아니므로 almond_user_id 를 떼면 안 된다
    expect(medusaClient.clearCustomerMetadataKey).not.toHaveBeenCalled();
  });

  it('진짜 유령 고객이면 email 로 찾은 고객을 쓰고 유령의 almond_user_id 를 제거한다', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_ghost', email: 'old@example.com' },
      byEmail: { id: 'cus_real', email: 'current@example.com' },
      ssotActive: true,
    });

    await service.handleMembershipStatusChanged(event('current@example.com'));

    expect(medusaClient.addCustomerToGroup).toHaveBeenCalledWith('cus_real', GROUP_ID);
    expect(medusaClient.clearCustomerMetadataKey).toHaveBeenCalledWith(
      'cus_ghost',
      'almond_user_id',
    );
  });

  // 만료 크론이 대상을 읽은 뒤 재가입하면 EXPIRED 가 뒤늦게 도착한다.
  it('SSOT 가 여전히 활성이면 그룹에서 빼지 않는다 (재가입·해지철회 뒤 도착한 EXPIRED)', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
      ssotActive: true,
    });

    const result = await service.handleMembershipStatusChanged({
      ...event('a@example.com'),
      status: 'EXPIRED',
    });

    expect(medusaClient.removeCustomerFromGroup).not.toHaveBeenCalled();
    expect(result.data.action).toBe('skipped');
  });

  it('SSOT 가 활성이 아니면 그대로 그룹에서 뺀다', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
      ssotActive: false,
    });

    await service.handleMembershipStatusChanged({ ...event('a@example.com'), status: 'CANCELLED' });

    expect(medusaClient.removeCustomerFromGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
  });

  // 백스톱이 한쪽에만 있다. 잘못 뺀 건은 02:30 전체 정합화가 도로 넣지만, 빼지 못한 건은
  // 02:00 정합화가 cafe24 연동 회원만 돌아 자체가입자가 영구히 할인을 유지한다.
  it('SSOT 조회가 실패하면 제거를 그대로 진행한다 (확인이 없던 동작으로 떨어진다)', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
      ssotError: new Error('membership service down'),
    });

    const result = await service.handleMembershipStatusChanged({
      ...event('a@example.com'),
      status: 'EXPIRED',
    });

    expect(medusaClient.removeCustomerFromGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
    expect(result.success).toBe(true);
  });

  // 가입 직후 해지하면 재시도로 밀린 ACTIVE 가 CANCELLED 보다 늦게 처리될 수 있다 (#481).
  it.each(['ACTIVE', 'RESUMED'] as const)(
    '자격이 이미 끝났으면 뒤늦은 %s 로 그룹에 넣지도 쿠폰을 주지도 않는다',
    async (status) => {
      const { service, medusaClient } = createService({
        byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
        ssotActive: false,
      });

      const result = await service.handleMembershipStatusChanged({ ...event('a@example.com'), status });

      expect(medusaClient.addCustomerToGroup).not.toHaveBeenCalled();
      expect(medusaClient.issuePromotionsByTrigger).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true, data: { userId: USER_ID, action: 'skipped' } });
    },
  );

  it('자격이 살아 있으면 ACTIVE 로 그룹에 넣고 가입 쿠폰을 준다', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
      ssotActive: true,
    });

    await service.handleMembershipStatusChanged(event('a@example.com'));

    expect(medusaClient.addCustomerToGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
    expect(medusaClient.issuePromotionsByTrigger).toHaveBeenCalledWith('cus_1', 'membership_activated');
  });

  // 모르는 채로 넣으면 되돌릴 사람이 없고, 건너뛰면 돈 낸 회원이 할인을 못 받는다. 던져서 inbox 가 다시 묻게 한다.
  it('넣기 전에 자격을 조회하지 못하면 넣지 않고 던져 재시도하게 한다', async () => {
    const { service, medusaClient } = createService({
      byAlmondUserId: { id: 'cus_1', email: 'a@example.com' },
      ssotError: new Error('membership service down'),
    });

    await expect(service.handleMembershipStatusChanged(event('a@example.com'))).rejects.toThrow(
      'membership service down',
    );

    expect(medusaClient.addCustomerToGroup).not.toHaveBeenCalled();
  });

  it('어느 경로로도 고객을 못 찾으면 SlowRetryInboxError 를 던져 장기 재시도로 넘긴다', async () => {
    const { service } = createService({ byAlmondUserId: null, byEmail: null });

    await expect(
      service.handleMembershipStatusChanged(event('nobody@example.com')),
    ).rejects.toThrow(SlowRetryInboxError);
  });

  it('탈퇴로 고객이 먼저 지워진 뒤 온 해지 이벤트는 재시도하지 않고 끝낸다', async () => {
    const { service, medusaClient } = createService({ byAlmondUserId: null, byEmail: null });

    const result = await service.handleMembershipStatusChanged({
      ...event(),
      status: 'CANCELLED',
    });

    expect(result).toEqual({ success: true, data: { userId: USER_ID, action: 'skipped' } });
    expect(medusaClient.removeCustomerFromGroup).not.toHaveBeenCalled();
  });
});

describe('MembershipMedusaSyncService.ensureInMembershipGroup', () => {
  const GROUP_ID = 'cusgroup_test';

  function createService(
    byAlmondUserId: { id: string; email: string } | null,
    addOutcome: 'added' | 'already' = 'added',
  ) {
    const medusaClient = {
      findCustomerByAlmondUserId: jest.fn().mockResolvedValue(byAlmondUserId),
      addCustomerToGroup: jest.fn().mockResolvedValue(addOutcome),
      issuePromotionsByTrigger: jest.fn().mockResolvedValue(undefined),
      refreshCustomerCartPrices: jest.fn().mockResolvedValue(undefined),
    };
    const eventTracking = { trackEffect: jest.fn().mockResolvedValue(undefined) };
    const membershipServiceClient = { getActiveUserIds: jest.fn().mockResolvedValue([]) };
    const service = new MembershipMedusaSyncService(
      medusaClient as any,
      eventTracking as any,
      membershipServiceClient as any,
    );
    return { service, medusaClient };
  }

  beforeEach(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = GROUP_ID;
  });

  it('almond_user_id 매칭 고객을 그룹에 추가하고 added 를 반환하며 카트를 재계산한다', async () => {
    const { service, medusaClient } = createService({ id: 'cus_1', email: 'a@example.com' });

    const result = await service.ensureInMembershipGroup('user-1');

    expect(result).toBe('added');
    expect(medusaClient.addCustomerToGroup).toHaveBeenCalledWith('cus_1', GROUP_ID);
    expect(medusaClient.refreshCustomerCartPrices).toHaveBeenCalledWith('cus_1');
  });

  it('이미 소속이면 already 를 반환하고 쿠폰 발급/카트 refresh 를 부르지 않는다 (매일 전원 호출 방지)', async () => {
    const { service, medusaClient } = createService({ id: 'cus_1', email: 'a@example.com' }, 'already');

    const result = await service.ensureInMembershipGroup('user-1');

    expect(result).toBe('already');
    expect(medusaClient.issuePromotionsByTrigger).not.toHaveBeenCalled();
    expect(medusaClient.refreshCustomerCartPrices).not.toHaveBeenCalled();
  });

  it('정합화는 어떤 경우에도 쿠폰을 발급하지 않고, 카트 재계산 실패는 삼킨다', async () => {
    const { service, medusaClient } = createService({ id: 'cus_1', email: 'a@example.com' });
    medusaClient.refreshCustomerCartPrices.mockRejectedValue(new Error('refresh down'));

    const result = await service.ensureInMembershipGroup('user-1');

    expect(result).toBe('added');
    expect(medusaClient.issuePromotionsByTrigger).not.toHaveBeenCalled();
  });

  it('고객을 못 찾으면 no_customer 를 반환하고 그룹 추가를 시도하지 않는다', async () => {
    const { service, medusaClient } = createService(null);

    const result = await service.ensureInMembershipGroup('user-1');

    expect(result).toBe('no_customer');
    expect(medusaClient.addCustomerToGroup).not.toHaveBeenCalled();
  });

  it('그룹 ID 미설정이면 skipped 를 반환한다', async () => {
    delete process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
    const { service, medusaClient } = createService({ id: 'cus_1', email: 'a@example.com' });

    const result = await service.ensureInMembershipGroup('user-1');

    expect(result).toBe('skipped');
    expect(medusaClient.findCustomerByAlmondUserId).not.toHaveBeenCalled();
  });
});
