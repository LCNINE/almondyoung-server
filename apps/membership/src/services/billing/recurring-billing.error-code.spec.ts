import { PlanService } from '../plan.service';
import { RecurringBillingService } from './recurring-billing.service';

/** 정기결제 실패의 오류 코드가 플랜 서비스의 안내 문구에 매이지 않는지 고정한다. */
describe('RecurringBillingService.processDueBillings — 오류 코드', () => {
  it('계약의 플랜이 없으면 PLAN_NOT_FOUND', async () => {
    const planService = new PlanService({ findPlanById: jest.fn().mockResolvedValue(null) } as never, {} as never);
    const service = new RecurringBillingService(
      {
        findDueContracts: jest.fn().mockResolvedValue([{ id: 'c1', planId: 'p1', billingPath: 'CHARGE' }]),
        findDunningItems: jest.fn().mockResolvedValue([]),
      } as never,
      { processSingleBilling: (contract: { planId: string }) => planService.getPlanDetails(contract.planId) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const [result] = await service.processDueBillings();

    expect(result).toMatchObject({ contractId: 'c1', success: false, errorCode: 'PLAN_NOT_FOUND' });
  });
});
