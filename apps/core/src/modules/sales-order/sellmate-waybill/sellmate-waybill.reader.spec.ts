import { PgDialect } from 'drizzle-orm/pg-core';
import { wmsTrackingMatch } from './sellmate-waybill.reader';

describe('wmsTrackingMatch', () => {
  it('WMS 번호도 공백·하이픈을 지운 값으로 비교한다(수동 등록 번호는 trim 만 하고 저장된다)', () => {
    const query = new PgDialect().sqlToQuery(wmsTrackingMatch(['537995369001', '45731120061']));

    expect(query.sql).toBe(`regexp_replace("waybills"."tracking_no", '[[:space:]-]', '', 'g') in ($1, $2)`);
    expect(query.params).toEqual(['537995369001', '45731120061']);
  });
});
