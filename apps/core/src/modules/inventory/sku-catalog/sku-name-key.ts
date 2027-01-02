import { sql } from 'drizzle-orm';
import { wmsTables } from '../schema/inventory.schema';

const WHITESPACE =
  '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

export function skuNameKey(name: string): string {
  return name.normalize('NFC').trim();
}

export const skuNameKeyColumn = sql<string>`btrim(normalize(${wmsTables.skus.name}, NFC), ${WHITESPACE})`;
