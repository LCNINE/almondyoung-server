import { BadRequestError, NotFoundError } from '@app/shared';
import { EntitlementManager } from './entitlement.manager';

/** 관리자 기간 조정이 거절될 때, 관리자 화면까지 이유가 전달되는 예외를 던지는지 고정한다. */
describe('EntitlementManager.adjustEntitlement — 거절', () => {
  const managerWith = (entitlements: unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'where', 'for']) chain[m] = () => chain;
    chain.limit = () => Promise.resolve(entitlements);
    const db = { transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ select: () => chain }) };
    return new EntitlementManager({ db } as never, {} as never);
  };

  it('남은 기간보다 많이 차감하면 가능한 일수를 담은 BadRequestError', async () => {
    const endsAt = new Date(Date.now() + 5.5 * 24 * 60 * 60 * 1000).toISOString();

    const result = managerWith([{ id: 'e-1', endsAt }]).adjustEntitlement('u-1', -30, '사유', 'admin-1');

    await expect(result).rejects.toBeInstanceOf(BadRequestError);
    await expect(result).rejects.toThrow('최대 5일까지만 차감할 수 있습니다');
  });

  it('활성 구독이 없으면 NotFoundError', async () => {
    const result = managerWith([]).adjustEntitlement('u-1', 10, '사유', 'admin-1');

    await expect(result).rejects.toBeInstanceOf(NotFoundError);
  });
});
