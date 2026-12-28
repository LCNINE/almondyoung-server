import { PgDialect } from 'drizzle-orm/pg-core';
import { skuNameKey, skuNameKeyColumn } from './sku-name-key';

describe('skuNameKey', () => {
  it('앞뒤 공백과 자모 분해 차이를 없앤다', () => {
    expect(skuNameKey(`\u3000 ${'누드핑크'.normalize('NFD')}\t\u00a0`)).toBe('누드핑크');
  });

  it('대소문자와 가운데 공백은 그대로 둔다', () => {
    expect(skuNameKey(' Gel  a ')).toBe('Gel  a');
  });

  it('쿼리도 자바스크립트가 떼는 공백을 전부 뗀다', () => {
    const { sql, params } = new PgDialect().sqlToQuery(skuNameKeyColumn);
    const trimmed = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter(
      (char) => char.trim() === '',
    );

    expect(sql).toBe('btrim(normalize("skus"."name", NFC), $1)');
    expect([...String(params[0])].sort()).toEqual(trimmed.sort());
  });
});
