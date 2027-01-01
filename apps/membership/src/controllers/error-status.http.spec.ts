import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ExecutionContext } from '@nestjs/common';
import { JwtAuthGuard } from '@app/authorization';
import { GlobalExceptionFilter } from '@app/shared/filters/http-exception.filter';
import { AdminOperationsService } from '../services/admin-operations.service';
import { ArrearsReader } from '../services/arrears/arrears.reader';
import { BenefitManager } from '../services/benefit/benefit.manager';
import { BenefitReader } from '../services/benefit/benefit.reader';
import { BenefitTrackingService } from '../services/benefit-tracking.service';
import { EntitlementManager } from '../services/entitlement/entitlement.manager';
import { EntitlementService } from '../services/entitlement.service';
import { PauseManager } from '../services/pause/pause.manager';
import { PauseService } from '../services/pause.service';
import { PlanService } from '../services/plan.service';
import { SubscriptionService } from '../services/subscription.service';
import { InternalApiKeyGuard } from '../shared/guards/internal-api-key.guard';
import { BenefitTrackingController } from './benefit-tracking.controller';
import { InternalMembershipController } from './internal-membership.controller';
import { PauseController } from './pause.controller';
import { PlanController } from './plan.controller';

/**
 * 서비스가 던진 예외가 어떤 상태 코드로 나가는지를 HTTP 끝에서 고정한다.
 *
 * 컨트롤러가 오류 «문구»를 검사해 상태 코드를 정하던 때는 문구와 검사가 어긋나면 조용히 500 이 됐다.
 * 그래서 서비스·매니저·전역 필터는 실물을 쓰고, DB 를 읽는 자리만 대역으로 바꾼다.
 */
const TIER_ID = '0b6f0c5e-6f0c-4c39-9d3e-0a3b7f1c2d4e';

describe('membership 오류 응답의 상태 코드', () => {
  let app: NestFastifyApplication;

  const planReader = { findPlanById: jest.fn(), findTierWithPlans: jest.fn() };
  const pauseReader = { findActiveNonPausedEntitlement: jest.fn(), findPausedEntitlement: jest.fn() };
  const benefitReader = { findDiscountEventByOrderId: jest.fn() };
  const benefitManager = { cancelDiscount: jest.fn(), recordDiscount: jest.fn() };
  const pastPauses = jest.fn<unknown[], []>();
  const blackoutPeriods = jest.fn<unknown[], []>();
  const currentEntitlements = jest.fn<unknown[], []>();

  const pauseManager = new PauseManager(
    { db: { select: () => ({ from: () => ({ where: () => Promise.resolve(pastPauses()) }) }) } } as never,
    {
      getNumberPolicy: (_type: string, _key: string, _tierId: string, fallback: number) => Promise.resolve(fallback),
      getPolicyValue: () => Promise.resolve({ periods: blackoutPeriods() }),
    } as never,
  );

  const grantTx = {
    select: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ['from', 'where', 'innerJoin', 'orderBy', 'for']) chain[m] = () => chain;
      chain.limit = () => Promise.resolve(currentEntitlements());
      return chain;
    },
  };
  const entitlementManager = new EntitlementManager(
    { run: (fn: (tx: unknown) => Promise<unknown>) => fn(grantTx) } as never,
    {} as never,
  );

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PlanController, PauseController, BenefitTrackingController, InternalMembershipController],
      providers: [
        { provide: PlanService, useValue: new PlanService(planReader as never, {} as never) },
        { provide: PauseService, useValue: new PauseService(pauseReader as never, pauseManager, {} as never) },
        BenefitTrackingService,
        { provide: SubscriptionService, useValue: {} },
        { provide: BenefitReader, useValue: benefitReader },
        { provide: BenefitManager, useValue: benefitManager },
        {
          provide: AdminOperationsService,
          useValue: {
            adminGrantSubscriptionByDays: (userId: string, days: number, memo: string | null, adminId: string) =>
              entitlementManager.grantByDays(userId, days, memo, adminId),
          },
        },
        { provide: EntitlementService, useValue: {} },
        { provide: ArrearsReader, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest<{ user: unknown }>().user = { userId: 'u-1', email: 'u1@example.com' };
          return true;
        },
      })
      .overrideGuard(InternalApiKeyGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    pastPauses.mockReturnValue([]);
    blackoutPeriods.mockReturnValue([]);
    pauseReader.findActiveNonPausedEntitlement.mockResolvedValue({ id: 'e-1', tierId: TIER_ID });
  });

  describe('플랜·티어 조회', () => {
    it.each(['/plans/not-a-uuid', '/tiers/not-a-uuid/plans', '/tiers/not-a-uuid/benefits'])(
      '%s — 형식이 틀린 ID 는 400',
      async (url) => {
        const res = await app.inject({ method: 'GET', url });

        expect(res.statusCode).toBe(400);
      },
    );

    it('없는 플랜은 404', async () => {
      planReader.findPlanById.mockResolvedValue(null);

      const res = await app.inject({ method: 'GET', url: `/plans/${TIER_ID}` });

      expect(res.statusCode).toBe(404);
    });

    it('없는 티어의 혜택은 404', async () => {
      planReader.findTierWithPlans.mockResolvedValue(null);

      const res = await app.inject({ method: 'GET', url: `/tiers/${TIER_ID}/benefits` });

      expect(res.statusCode).toBe(404);
    });
  });

  describe('일시정지', () => {
    // 요청 스키마가 이미 지난 종료일을 거절하므로 오늘 기준으로 만든다.
    const daysFromNow = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const pauseFor = (days: number) =>
      app.inject({
        method: 'POST',
        url: '/pause',
        payload: { startDate: daysFromNow(10), endDate: daysFromNow(10 + days) },
      });

    it('최소 기간보다 짧으면 400 과 그 이유', async () => {
      const res = await pauseFor(2);

      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toBe('최소 7일 이상 일시정지해야 합니다');
    });

    it('최대 기간보다 길면 400 과 그 이유', async () => {
      const res = await pauseFor(180);

      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toBe('최대 90일까지만 일시정지 가능합니다');
    });

    it('일시정지 제한 기간과 겹치면 400 과 그 이유', async () => {
      blackoutPeriods.mockReturnValue([
        { name: '행사', startDate: daysFromNow(0), endDate: daysFromNow(60), reason: '행사 기간' },
      ]);

      const res = await pauseFor(20);

      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toContain('행사 기간에는 일시정지할 수 없습니다');
    });

    it('올해 횟수를 다 썼으면 400 과 그 이유', async () => {
      pastPauses.mockReturnValue([
        { eventType: 'START', effectiveAt: new Date() },
        { eventType: 'START', effectiveAt: new Date() },
      ]);

      const res = await pauseFor(20);

      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toBe('연간 최대 2회까지만 일시정지 가능합니다');
    });

    it('일시정지할 구독이 없으면 404', async () => {
      pauseReader.findActiveNonPausedEntitlement.mockResolvedValue(null);

      const res = await pauseFor(20);

      expect(res.statusCode).toBe(404);
    });

    it('재개할 구독이 없으면 404', async () => {
      pauseReader.findPausedEntitlement.mockResolvedValue(null);

      const res = await app.inject({ method: 'POST', url: '/pause/resume', payload: {} });

      expect(res.statusCode).toBe(404);
    });

    it('이미 재개된 구독이면 409', async () => {
      pauseReader.findPausedEntitlement.mockResolvedValue({ id: 'e-1', pausedAt: new Date() });
      const resumePause = jest.spyOn(pauseManager, 'resumePause').mockResolvedValue(null);

      const res = await app.inject({ method: 'POST', url: '/pause/resume', payload: {} });

      resumePause.mockRestore();
      expect(res.statusCode).toBe(409);
    });
  });

  describe('주문 취소 혜택 차감', () => {
    const cancel = () =>
      app.inject({ method: 'POST', url: '/membership/benefits/internal/cancel', payload: { orderId: 'order_1' } });

    it('할인 기록이 없는 주문은 되돌릴 것이 없으므로 성공한다', async () => {
      benefitReader.findDiscountEventByOrderId.mockResolvedValue(null);

      const res = await cancel();

      expect(res.statusCode).toBe(201);
      expect(benefitManager.cancelDiscount).not.toHaveBeenCalled();
    });

    it('차감이 실패하면 500 — 호출자가 진짜 실패를 구별한다', async () => {
      benefitReader.findDiscountEventByOrderId.mockResolvedValue({ orderId: 'order_1' });
      benefitManager.cancelDiscount.mockRejectedValue(new Error('row already locked'));

      const res = await cancel();

      expect(res.statusCode).toBe(500);
    });
  });

  describe('내부 구독 지급', () => {
    const grant = () => app.inject({ method: 'POST', url: '/internal/grant', payload: { userId: 'u-1', days: 30 } });

    it('이미 활성 구독이 있으면 지급하지 않고 200', async () => {
      currentEntitlements.mockReturnValue([{ id: 'e-1' }]);

      const res = await grant();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ granted: false, reason: 'already_active' });
    });

    it('문구가 비슷한 다른 실패를 «이미 지급됨» 으로 삼키지 않는다', async () => {
      currentEntitlements.mockImplementation(() => {
        throw new Error('조회 실패: 이미 활성 구독 확인 쿼리가 끊겼습니다');
      });

      const res = await grant();

      expect(res.statusCode).toBe(500);
    });
  });
});
