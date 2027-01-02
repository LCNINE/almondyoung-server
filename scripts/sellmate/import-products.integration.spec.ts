import * as postgres from 'postgres';
import { randomUUID } from 'crypto';
import { dropTakenNames, type Sku } from './import-products';

/**
 * 실행: COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- 'import-products\\.integration\\.spec\\.ts$'
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('import-products 의 이름 확인 (실 Postgres)', () => {
  let sql: postgres.Sql;

  beforeAll(() => {
    sql = postgres(DATABASE_URL ?? '', { max: 1 });
  });

  afterAll(async () => {
    await sql?.end();
  });

  it('지우지 않은 재고의 이름만 이미 있는 이름으로 본다', async () => {
    const id = randomUUID().slice(0, 8);
    const sku = (code: string, name: string): Sku => ({
      code: `${code}-${id}`,
      name: `${name}-${id}`,
      optionKey: null,
      groupCode: null,
      barcode: '',
      barcode2: '',
    });
    const [held, removed] = [sku('OLD', '글루'), sku('GONE', '리무버')];

    await sql`BEGIN`;

    try {
      await sql`INSERT INTO skus (code, name, is_deleted) VALUES (${held.code}, ${held.name}, false), (${removed.code}, ${removed.name}, true)`;

      const { skus, taken } = await dropTakenNames(sql, {
        groups: [],
        skus: [sku('N1', '글루'), sku('N2', '리무버')],
      });

      expect(skus.map(({ code }) => code)).toEqual([`N2-${id}`]);
      expect(taken).toEqual([{ code: `N1-${id}`, name: held.name, ownerCode: held.code }]);
    } finally {
      await sql`ROLLBACK`;
    }
  });
});
