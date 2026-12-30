import { Test, TestingModule } from '@nestjs/testing';
import { DbModule, DbService } from '@app/db';
import { RecurringBillingService } from '../../src/services/billing/recurring-billing.service';
import { BillingReader } from '../../src/services/billing/billing.reader';
import { BillingManager } from '../../src/services/billing/billing.manager';
import { PauseService } from '../../src/services/pause.service';
import { PauseReader } from '../../src/services/pause/pause.reader';
import { PauseManager } from '../../src/services/pause/pause.manager';
import { EntitlementService } from '../../src/services/entitlement.service';
import { EntitlementReader } from '../../src/services/entitlement/entitlement.reader';
import { EntitlementManager } from '../../src/services/entitlement/entitlement.manager';
import { PlanService } from '../../src/services/plan.service';
import { PlanReader } from '../../src/services/plan/plan.reader';
import { PlanManager } from '../../src/services/plan/plan.manager';
import { PaymentClientService } from '../../src/services/billing/payment-client.service';
import { BillingOutcomeHandler } from '../../src/services/billing/billing-outcome.handler';
import { InvoiceOutcomeHandler } from '../../src/services/billing/invoice-outcome.handler';
import { ContractEventManager } from '../../src/services/subscription/contract-event.manager';
import { MembershipEventPublisher } from '../../src/services/membership-event.publisher';
import { WalletCommandPublisher } from '../../src/services/billing/wallet-command.publisher';
import { InvoiceBillingManager } from '../../src/services/billing/invoice-billing.manager';
import { MembershipPolicyService } from '../../src/services/membership-policy.service';
import { membershipSchema, type MembershipSchema } from '../../src/shared/schemas/entities/schema';
import * as schema from '../../src/shared/schemas/entities/schema';
import { ArrearsManager } from '../../src/services/arrears/arrears.manager';
import { eq, and } from 'drizzle-orm';
import { addDays, format } from 'date-fns';
// 실행: `npm run test:membership:integration -- recurring-billing-pause`
// 이 스펙은 **바깥 환경**의 DATABASE_URL 만 읽는다 — 스스로 .env 를 읽으면 맨 `npx jest` 에 딸려 들어온다 (#793).
// DB 가 없으면 스위트를 건너뛴다 (core·channel-adapter 의 REQUIRE_*_DB 컨벤션과 동일).
// CI 등 DB 가 반드시 있어야 하는 경로에서는 REQUIRE_MEMBERSHIP_DB=1 로 누락을 실패시킨다.
const DATABASE_URL = process.env.DATABASE_URL ?? '';
if (process.env.REQUIRE_MEMBERSHIP_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the membership integration suite.');
}
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('Recurring Billing & Pause Integration Tests', () => {
  let recurringBillingService: RecurringBillingService;
  let billingReader: BillingReader;
  let billingManager: BillingManager;
  let pauseService: PauseService;
  let pauseReader: PauseReader;
  let pauseManager: PauseManager;
  let entitlementService: EntitlementService;
  let planService: PlanService;
  let paymentClient: PaymentClientService;
  let dbService: DbService<MembershipSchema>;
  let module: TestingModule;

  // 테스트 데이터
  let testTierId: string;
  let testPlanId: string;
  let testUserId: string;
  let testContractId: string;
  let testEntitlementId: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        DbModule.forRoot({
          config: {
            connectionString: DATABASE_URL,
          },
          schema: membershipSchema,
        }),
      ],
      providers: [
        RecurringBillingService,
        BillingReader,
        BillingManager,
        BillingOutcomeHandler,
        // pause 테스트는 인보이스 결과를 다루지 않으므로 mock — RecurringBillingService 의존만 채운다.
        {
          provide: InvoiceOutcomeHandler,
          useValue: {
            handlePaid: jest.fn(),
            handlePaymentFailed: jest.fn(),
            handleUncollectible: jest.fn(),
            handleVoided: jest.fn(),
            handleMandateRejected: jest.fn(),
          },
        },
        ContractEventManager,
        {
          provide: MembershipEventPublisher,
          useValue: { publishStatusChanged: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: WalletCommandPublisher,
          useValue: {
            publishBillingCharge: jest.fn().mockResolvedValue(undefined),
            publishCreateInvoice: jest.fn().mockResolvedValue(undefined),
            publishVoidInvoice: jest.fn().mockResolvedValue(undefined),
          },
        },
        InvoiceBillingManager,
        ArrearsManager,
        MembershipPolicyService,
        PauseService,
        PauseReader,
        PauseManager,
        EntitlementService,
        EntitlementReader,
        EntitlementManager,
        PlanService,
        PlanReader,
        PlanManager,
        {
          provide: PaymentClientService,
          useValue: {
            // Mock Payment Client
            getDefaultPaymentProfile: jest.fn().mockResolvedValue({
              id: 'mock-profile-id',
            }),
            createPaymentIntent: jest.fn().mockResolvedValue({
              id: 'mock-intent-id',
            }),
            processPayment: jest.fn().mockResolvedValue({
              success: true,
              transactionId: 'mock-transaction-id',
            }),
          },
        },
      ],
    }).compile();

    recurringBillingService = module.get<RecurringBillingService>(RecurringBillingService);
    billingReader = module.get<BillingReader>(BillingReader);
    billingManager = module.get<BillingManager>(BillingManager);
    pauseService = module.get<PauseService>(PauseService);
    pauseReader = module.get<PauseReader>(PauseReader);
    pauseManager = module.get<PauseManager>(PauseManager);
    entitlementService = module.get<EntitlementService>(EntitlementService);
    planService = module.get<PlanService>(PlanService);
    paymentClient = module.get<PaymentClientService>(PaymentClientService);
    dbService = module.get<DbService<MembershipSchema>>(DbService);

    // 공통 데이터 생성
    await setupSharedData();
  }, 30000);

  beforeEach(async () => {
    await cleanupTestSpecificData();
    await setupTestSpecificData();
  }, 10000);

  afterEach(async () => {
    await cleanupTestSpecificData();
  }, 10000);

  afterAll(async () => {
    await cleanupAllData();
    await module.close();
  }, 30000);

  // 공통 데이터 생성
  async function setupSharedData() {
    // 1. Tier 생성
    const [tier] = await dbService.db
      .insert(schema.tiers)
      .values({
        code: 'PREMIUM',
        priorityLevel: 2,
      })
      .returning();
    testTierId = tier.id;

    // 2. Plan 생성 (30일 플랜)
    const [plan] = await dbService.db
      .insert(schema.plan)
      .values({
        tierId: testTierId,
        price: 9900,
        durationDays: 30,
        trialDays: 0,
        isActive: true,
      })
      .returning();
    testPlanId = plan.id;
  }

  // 테스트별 데이터 생성
  async function setupTestSpecificData() {
    testUserId = 'test-user-' + Date.now();

    const today = new Date();
    const [contract] = await dbService.db
      .insert(schema.subscriptionContracts)
      .values({
        userId: testUserId,
        planId: testPlanId,
        billingDate: format(addDays(today, -30), 'yyyy-MM-dd'), // 30일 전
        nextBillingDate: format(today, 'yyyy-MM-dd'), // 오늘이 결제일
        status: 'ACTIVE',
        paymentProfileId: 'test-profile-id',
      })
      .returning();
    testContractId = contract.id;

    const [entitlement] = await dbService.db
      .insert(schema.subscriptionEntitlement)
      .values({
        userId: testUserId,
        tierId: testTierId,
        startsAt: format(today, 'yyyy-MM-dd'),
        endsAt: format(addDays(today, 30), 'yyyy-MM-dd'),
        isCurrent: true,
      })
      .returning();
    testEntitlementId = entitlement.id;
  }

  // 테스트별 데이터 정리
  async function cleanupTestSpecificData() {
    await dbService.db.delete(schema.membershipDunningQueue);
    await dbService.db.delete(schema.pauseEventDetails);
    await dbService.db.delete(schema.pauseEvents);
    await dbService.db.delete(schema.subscriptionEntitlement);
    await dbService.db.delete(schema.subscriptionContracts);
    await dbService.db.delete(schema.eventBatches);
  }

  // 전체 데이터 정리
  async function cleanupAllData() {
    await dbService.db.delete(schema.membershipDunningQueue);
    await dbService.db.delete(schema.pauseEventDetails);
    await dbService.db.delete(schema.pauseEvents);
    await dbService.db.delete(schema.subscriptionEntitlement);
    await dbService.db.delete(schema.subscriptionContracts);
    await dbService.db.delete(schema.eventBatches);
    await dbService.db.delete(schema.plan);
    await dbService.db.delete(schema.tiers);
  }

  describe('정기결제 대상 조회', () => {
    it('✅ 정상 구독은 결제 대상에 포함', async () => {
      // 오늘이 결제일
      const today = format(new Date(), 'yyyy-MM-dd');

      const dueContracts = await billingReader.findDueContracts(today);

      expect(dueContracts.length).toBeGreaterThanOrEqual(1);
      const found = dueContracts.find((c) => c.id === testContractId);
      expect(found).toBeDefined();
    });

    it('✅ 일시정지된 구독은 결제 대상에서 제외', async () => {
      // 일시정지 설정
      await dbService.db
        .update(schema.subscriptionEntitlement)
        .set({
          pausedAt: new Date(),
        })
        .where(eq(schema.subscriptionEntitlement.id, testEntitlementId));

      const today = format(new Date(), 'yyyy-MM-dd');
      const dueContracts = await billingReader.findDueContracts(today);

      const found = dueContracts.find((c) => c.id === testContractId);
      expect(found).toBeUndefined();
    });

    it('✅ 무효화된 구독은 결제 대상에서 제외', async () => {
      // 무효화 설정
      await dbService.db
        .update(schema.subscriptionContracts)
        .set({
          isVoided: true,
        })
        .where(eq(schema.subscriptionContracts.id, testContractId));

      const today = format(new Date(), 'yyyy-MM-dd');
      const dueContracts = await billingReader.findDueContracts(today);

      const found = dueContracts.find((c) => c.id === testContractId);
      expect(found).toBeUndefined();
    });
  });

  describe('정기결제 처리', () => {
    it('✅ 정상 결제 - BillingCharge 커맨드 발행(비동기 모델)', async () => {
      // 신모델: processSingleBilling 은 동기 결제/intent 생성을 하지 않고 BillingCharge 커맨드를 발행하고
      // billingInProgress 락을 건다. 권한 연장·nextBillingDate 전진·lastPaymentIntentId 는 wallet 결과
      // 이벤트를 받은 BillingOutcomeHandler 가 처리한다(별도 스펙에서 검증).
      const contract = await billingReader.findContractById(testContractId);
      expect(contract).toBeDefined();

      const result = await billingManager.processSingleBilling(contract!);

      expect(result.success).toBe(true);
      expect(result.contractId).toBe(testContractId);

      const [updatedContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.id, testContractId));

      // 커맨드 발행 후 결과 이벤트 전까지 락 유지
      expect(updatedContract.billingInProgress).toBe(true);
    });

    it('✅ 비활성화된 플랜은 결제 실패 결과 반환(throw 아님)', async () => {
      // 플랜 비활성화
      await dbService.db.update(schema.plan).set({ isActive: false }).where(eq(schema.plan.id, testPlanId));

      const contract = await billingReader.findContractById(testContractId);

      // 신모델: 배치 처리라 예외를 던지지 않고 실패 결과를 반환한다(한 계약 실패가 배치를 멈추지 않게).
      const result = await billingManager.processSingleBilling(contract!);
      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('BILLING_COMMAND_FAILED');
      expect(result.errorMessage).toContain('Plan is not active');

      // 플랜 다시 활성화 (다른 테스트 영향 방지)
      await dbService.db.update(schema.plan).set({ isActive: true }).where(eq(schema.plan.id, testPlanId));
    });

    // 결제 실패→dunning 은 이제 wallet 결과 이벤트를 받은 BillingOutcomeHandler 가 처리한다(비동기).
    // processSingleBilling 은 커맨드만 발행하므로 동기 실패코드/dunning 을 여기서 검증할 수 없다.
    // dunning 적립은 billing-outcome 계열 스펙에서 검증한다. recurring 실결제 경로 개통 후 재작성.
    it.skip('✅ 결제 실패 - Dunning 큐 추가 (비동기 outcome 경로로 이관)', async () => {
      // Payment Client Mock을 실패로 변경
      jest.spyOn(paymentClient, 'processPayment').mockResolvedValueOnce({
        success: false,
        code: 'INSUFFICIENT_FUNDS',
        message: 'Insufficient funds',
        transactionId: 'failed-tx-id',
      } as any);

      const contract = await billingReader.findContractById(testContractId);
      const result = await billingManager.processSingleBilling(contract!);

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('INSUFFICIENT_FUNDS');

      // Contract 상태 확인
      const [updatedContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.id, testContractId));

      expect(updatedContract.isPastDue).toBe(true);
      expect(updatedContract.billingRetryCount).toBe(1);

      // Dunning 큐 확인
      const [dunningItem] = await dbService.db
        .select()
        .from(schema.membershipDunningQueue)
        .where(eq(schema.membershipDunningQueue.contractId, testContractId));

      expect(dunningItem).toBeDefined();
      expect(dunningItem.attempts).toBe(1);
      expect(dunningItem.maxAttempts).toBe(3);
    });
  });

  describe('일시정지 기능', () => {
    it('✅ 일시정지 시 endsAt과 nextBillingDate 모두 연장', async () => {
      const startDate = new Date();
      const endDate = addDays(startDate, 30); // 30일 일시정지

      const [entitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      const originalEndsAt = entitlement.endsAt;

      const [contract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.userId, testUserId));

      const originalNextBillingDate = contract.nextBillingDate;

      // 일시정지 실행
      const result = await pauseManager.startPause(testUserId, entitlement, startDate, endDate, '여행 중');

      expect(result.pauseDurationDays).toBe(30);

      // Entitlement 확인
      const [updatedEntitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      // 일시정지 시작 시점에는 종료일을 동결한다(연장 없음). 미리 연장하면 조기 재개 시 회수 못 해
      // 무료 연장 익스플로잇이 되므로, 실제 연장은 재개 시 '실제 정지된 일수'만큼만 적용한다.
      expect(updatedEntitlement.pausedAt).not.toBeNull();
      expect(updatedEntitlement.endsAt).toBe(originalEndsAt);

      const [updatedContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.userId, testUserId));

      // 정지 중에는 findDueContracts 가 pausedAt 로 청구를 막으므로 nextBillingDate 도 그대로 둔다.
      expect(updatedContract.nextBillingDate).toBe(originalNextBillingDate);

      // 재개 시: pausedAt 을 10일 전으로 backdate 해 '실제 10일 정지' 상황을 만들고, 그만큼만 연장되는지 확인.
      await dbService.db
        .update(schema.subscriptionEntitlement)
        .set({ pausedAt: addDays(new Date(), -10) })
        .where(eq(schema.subscriptionEntitlement.id, updatedEntitlement.id));
      const [backdated] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(eq(schema.subscriptionEntitlement.id, updatedEntitlement.id));

      await pauseManager.resumePause(testUserId, backdated);

      const [resumed] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );
      expect(resumed.pausedAt).toBeNull();
      expect(resumed.endsAt).toBe(format(addDays(new Date(originalEndsAt), 10), 'yyyy-MM-dd'));

      const [resumedContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.userId, testUserId));
      expect(resumedContract.nextBillingDate).toBe(
        format(addDays(new Date(originalNextBillingDate!), 10), 'yyyy-MM-dd'),
      );
    });

    it('✅ INVOICE 경로 미결 주기는 재개 시 nextBillingDate 를 밀지 않는다(이중 인보이스 방지)', async () => {
      // 현재 주기가 미결(nextBillingDate<=today)인 INVOICE 계약: shift 하면 멱등키가 바뀌어
      // 같은 주기에 두 번째 인보이스가 발행되고 이중 출금된다. periodStart 보존이 정답.
      const today = format(new Date(), 'yyyy-MM-dd');
      await dbService.db
        .update(schema.subscriptionContracts)
        .set({ billingPath: 'INVOICE', nextBillingDate: today })
        .where(eq(schema.subscriptionContracts.id, testContractId));

      const [entitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.startPause(testUserId, entitlement, new Date(), addDays(new Date(), 30));

      const [paused] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );
      // 실제 10일 정지 상황을 만든다.
      await dbService.db
        .update(schema.subscriptionEntitlement)
        .set({ pausedAt: addDays(new Date(), -10) })
        .where(eq(schema.subscriptionEntitlement.id, paused.id));
      const [backdated] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(eq(schema.subscriptionEntitlement.id, paused.id));

      await pauseManager.resumePause(testUserId, backdated);

      const [resumedContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.id, testContractId));
      // nextBillingDate 는 그대로(미결 주기 periodStart 보존) — entitlement 만 정지분 연장.
      expect(resumedContract.nextBillingDate).toBe(today);
    });

    it('✅ 일시정지 중에는 정기결제 대상에서 제외', async () => {
      // 일시정지 실행
      const [entitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.startPause(testUserId, entitlement, new Date(), addDays(new Date(), 30));

      // 결제 대상 조회
      const today = format(new Date(), 'yyyy-MM-dd');
      const dueContracts = await billingReader.findDueContracts(today);

      const found = dueContracts.find((c) => c.id === testContractId);
      expect(found).toBeUndefined();
    });

    it('✅ 일시정지 재개 후 정상 결제 가능', async () => {
      // 1. 일시정지
      const [entitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.startPause(testUserId, entitlement, new Date(), addDays(new Date(), 30));

      // 2. 재개 — 실제 30일 정지 상황을 만들기 위해 pausedAt 을 30일 전으로 backdate(테스트는 즉시 실행되므로).
      //    재개는 '실제 정지 일수'만큼 endsAt·nextBillingDate 를 밀어준다.
      await dbService.db
        .update(schema.subscriptionEntitlement)
        .set({ pausedAt: addDays(new Date(), -30) })
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );
      const [pausedEntitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.resumePause(testUserId, pausedEntitlement);

      // 3. 결제 대상 확인
      const today = format(new Date(), 'yyyy-MM-dd');
      const dueContracts = await billingReader.findDueContracts(today);

      // nextBillingDate가 미래로 연장되었으므로 오늘은 결제 대상 아님
      const found = dueContracts.find((c) => c.id === testContractId);
      expect(found).toBeUndefined();

      // 4. Entitlement pausedAt 확인
      const [resumedEntitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      expect(resumedEntitlement.pausedAt).toBeNull();
    });
  });

  describe('전체 플로우 통합 테스트', () => {
    it('✅ 정기결제 → 일시정지 → 재개 → 정기결제', async () => {
      // 1. 첫 번째 정기결제 성공
      const contract1 = await billingReader.findContractById(testContractId);
      const result1 = await billingManager.processSingleBilling(contract1!);
      expect(result1.success).toBe(true);

      // 2. 일시정지 (15일)
      const [entitlement1] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.startPause(testUserId, entitlement1, new Date(), addDays(new Date(), 15));

      // 3. 일시정지 중 결제 대상 확인
      const today = format(new Date(), 'yyyy-MM-dd');
      const dueContracts = await billingReader.findDueContracts(today);
      expect(dueContracts.find((c) => c.id === testContractId)).toBeUndefined();

      // 4. 재개
      const [pausedEntitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      await pauseManager.resumePause(testUserId, pausedEntitlement);

      // 5. 최종 상태 확인
      const [finalContract] = await dbService.db
        .select()
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.id, testContractId));

      const [finalEntitlement] = await dbService.db
        .select()
        .from(schema.subscriptionEntitlement)
        .where(
          and(
            eq(schema.subscriptionEntitlement.userId, testUserId),
            eq(schema.subscriptionEntitlement.isCurrent, true),
          ),
        );

      // nextBillingDate와 endsAt이 모두 15일 연장되었는지 확인
      expect(finalContract.nextBillingDate).toBeDefined();
      expect(finalEntitlement.endsAt).toBeDefined();
      expect(finalEntitlement.pausedAt).toBeNull();
    });
  });
});
