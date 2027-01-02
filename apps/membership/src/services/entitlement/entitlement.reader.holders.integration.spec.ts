import { Test, TestingModule } from '@nestjs/testing';
import { addDays, subDays } from 'date-fns';
import { DbModule, DbService } from '@app/db';
import * as schema from '../../shared/schemas/entities/schema';
import { membershipSchema, type MembershipSchema } from '../../shared/schemas/entities/schema';
import { EntitlementReader } from './entitlement.reader';

// 실행: npm run test:membership:integration -- entitlement.reader.holders
const DATABASE_URL = process.env.DATABASE_URL ?? '';
if (process.env.REQUIRE_MEMBERSHIP_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the membership integration suite.');
}
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const day = (d: Date) => d.toISOString().split('T')[0];

describeIfDb('EntitlementReader.getCurrentHolderUserIds (실 DB)', () => {
  let module: TestingModule;
  let reader: EntitlementReader;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [DbModule.forRoot({ config: { connectionString: DATABASE_URL }, schema: membershipSchema })],
      providers: [EntitlementReader],
    }).compile();
    await module.init();
    reader = module.get(EntitlementReader);

    const db = module.get<DbService<MembershipSchema>>(DbService);
    const [tier] = await db.db.insert(schema.tiers).values({ code: 'HOLDERS_IT', priorityLevel: 9001 }).returning();
    const now = new Date();
    const row = (userId: string, over: Partial<typeof schema.subscriptionEntitlement.$inferInsert>) => ({
      userId,
      tierId: tier.id,
      startsAt: day(subDays(now, 40)),
      endsAt: day(addDays(now, 10)),
      isCurrent: true,
      ...over,
    });
    await db.db.insert(schema.subscriptionEntitlement).values([
      row('active', {}),
      row('paused', { pausedAt: subDays(now, 3), endsAt: day(subDays(now, 1)) }),
      // 효성 CMS 는 결과가 다음 영업일에 온다. 만료 크론도 이 회원을 닫지 않는다
      row('billing-in-progress', { endsAt: day(subDays(now, 2)) }),
      row('ended', { isCurrent: false, closedAt: now }),
      row('rejoined', { isCurrent: false, closedAt: subDays(now, 20) }),
      row('rejoined', {}),
    ]);
  });

  afterAll(async () => {
    await module?.close();
  });

  it('이용권이 닫히지 않은 회원을 전부 준다 — 정지 중이거나 종료일만 지난 회원도 들어간다', async () => {
    expect((await reader.getCurrentHolderUserIds()).sort()).toEqual([
      'active',
      'billing-in-progress',
      'paused',
      'rejoined',
    ]);
  });

  it('회원을 지목하면 그중에서만 고르고, 빈 목록이면 빈 답을 준다', async () => {
    await expect(reader.getCurrentHolderUserIds(['ended', 'active'])).resolves.toEqual(['active']);
    await expect(reader.getCurrentHolderUserIds([])).resolves.toEqual([]);
  });
});
