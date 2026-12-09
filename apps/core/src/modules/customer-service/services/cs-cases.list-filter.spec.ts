import { drizzle } from 'drizzle-orm/pg-proxy';
import { csCases } from '../schema/customer-service.schema';
import { csCaseStateWhere } from './cs-cases.service';

const db = drizzle(() => Promise.resolve({ rows: [] }));

function queryFor(state?: 'unresolved' | 'closed') {
  return db.select({ id: csCases.id }).from(csCases).where(csCaseStateWhere(state)).toSQL();
}

describe('CS 사례 처리상태 검색', () => {
  it('미처리는 진행 중과 대기를 함께 찾는다', () => {
    const query = queryFor('unresolved');

    expect(query.params).toEqual(['open', 'pending']);
    expect(query.sql).toContain('"status" in ($1, $2)');
  });

  it('완료는 닫힌 사례만 찾는다', () => {
    const query = queryFor('closed');

    expect(query.params).toEqual(['closed']);
    expect(query.sql).toContain('"status" = $1');
  });

  it('전체에는 상태 조건이 없다', () => {
    const query = queryFor();

    expect(query.params).toEqual([]);
    expect(query.sql).not.toContain(' where ');
  });
});
