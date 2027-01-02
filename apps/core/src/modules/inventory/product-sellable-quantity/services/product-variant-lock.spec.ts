import { Test } from '@nestjs/testing';
import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DbTx } from '../../schema/inventory.schema';
import { lockProductVariants } from './product-variant-lock';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-1111-4111-8111-111111111111';

describe('lockProductVariants', () => {
  it('대소문자만 다른 품목은 같은 키로 한 번만, 정한 순서로 잠근다', async () => {
    const keys: unknown[] = [];
    const execute = jest.fn((query: SQL) => {
      keys.push(...new PgDialect().sqlToQuery(query).params);
    });

    const moduleRef = await Test.createTestingModule({
      providers: [{ provide: 'TX', useValue: { execute } }],
    }).compile();
    const tx = moduleRef.get<Pick<DbTx, 'execute'>>('TX');

    await lockProductVariants(tx, [B.toUpperCase(), A, B, A.toUpperCase()]);

    expect(keys).toEqual([A, B]);
  });
});
