import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { profiles, users, userServiceSchema, type UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { like } from 'drizzle-orm';
import { UsersBatchReader } from './users-batch.reader';

const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_USER_SERVICE_DB === '1' && !DATABASE_URL) {
  throw new Error('REQUIRE_USER_SERVICE_DB requires an explicit DATABASE_URL');
}
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const PREFIX = 'zzbatch';

describeIfDb('admin users batch — real database', () => {
  let dbService: DbService<UserServiceSchema>;
  let reader: UsersBatchReader;
  const ids: Record<string, string> = {};

  const makeUser = async (suffix: string, tenantId: string, phone: string | null) => {
    const [u] = await dbService.db
      .insert(users)
      .values({
        loginId: `${PREFIX}${suffix}`,
        username: `이름${suffix}`,
        nickname: suffix,
        email: `${PREFIX}${suffix}@example.test`,
        tenantId,
      })
      .returning({ id: users.id });

    if (phone) {
      await dbService.db.insert(profiles).values({ userId: u.id, phoneNumber: phone });
    }

    ids[suffix] = u.id;
  };
  const cleanup = () => dbService.db.delete(users).where(like(users.loginId, `${PREFIX}%`));

  beforeAll(async () => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, userServiceSchema);
    reader = new UsersBatchReader(dbService, '1');
    await cleanup();
    await makeUser('a', '1', '01011112222');
    await makeUser('b', '1', null);
  });
  afterAll(async () => {
    await cleanup();
    await dbService.onApplicationShutdown();
  });

  it('고른 회원을 한 번에 주고 없는 id 와 중복은 뺀다', async () => {
    const found = await reader.byIds([ids.a, ids.b, ids.a, randomUUID()]);

    expect(found.map((u) => u.id).sort()).toEqual([ids.a, ids.b].sort());
    expect(found.find((u) => u.id === ids.a)).toEqual({
      id: ids.a,
      username: '이름a',
      loginId: `${PREFIX}a`,
      email: `${PREFIX}a@example.test`,
      phoneNumber: '01011112222',
    });
    expect(found.find((u) => u.id === ids.b)?.phoneNumber).toBeNull();
  });

  it('이 앱이 섬기는 테넌트의 회원만 준다', async () => {
    const other = new UsersBatchReader(dbService, 'other-tenant');

    await expect(other.byIds([ids.a])).resolves.toEqual([]);
  });
});
