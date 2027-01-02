import { ConflictError, NotFoundError } from '@app/shared';
import { PlanService } from './plan.service';

/** 관리자 플랜·티어 변경이 거절될 때 상태 코드를 정하는 예외 종류를 고정한다. */
describe('PlanService — 관리자 변경 거절', () => {
  const serviceWith = (reader: Record<string, unknown>) => new PlanService(reader as never, {} as never);
  const found = (value: unknown) => jest.fn().mockResolvedValue(value);

  it('티어 코드가 겹치면 ConflictError', async () => {
    const service = serviceWith({ existsByTierCode: found(true) });

    await expect(service.createTier({ code: 'GOLD', priorityLevel: 1 } as never, 'a')).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('새 티어의 우선순위가 겹치면 ConflictError', async () => {
    const service = serviceWith({ existsByTierCode: found(false), existsByPriorityLevel: found(true) });

    await expect(service.createTier({ code: 'GOLD', priorityLevel: 1 } as never, 'a')).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('바꾸려는 우선순위가 겹치면 ConflictError', async () => {
    const service = serviceWith({ findTierById: found({ priorityLevel: 1 }), existsByPriorityLevel: found(true) });

    await expect(service.updateTier('t', { priorityLevel: 2 } as never, 'a')).rejects.toBeInstanceOf(ConflictError);
  });

  it('없는 티어를 고치거나 그 아래 플랜을 만들면 NotFoundError', async () => {
    const service = serviceWith({ findTierById: found(null) });

    await expect(service.updateTier('t', {} as never, 'a')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.createPlan({ tierId: 't' } as never, 'a')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('없는 플랜을 고치거나 켜고 끄면 NotFoundError', async () => {
    const service = serviceWith({ findPlanByIdAny: found(null) });

    await expect(service.updatePlan('p', {} as never, 'a')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.deactivatePlan('p', '사유', 'a')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.activatePlan('p', 'a')).rejects.toBeInstanceOf(NotFoundError);
  });
});
