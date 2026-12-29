import { sql, type SQL } from 'drizzle-orm';

/** 안심번호·채움번호를 같은 고객의 근거에서 뺀다. 조회와 DB 색인이 이 식을 함께 쓴다. */
export const ownPhoneSql = (expr: SQL) => sql`(
  CASE WHEN length(regexp_replace(coalesce(${expr}, ''), '\\D', '', 'g')) >= 9
        AND coalesce(${expr}, '') NOT LIKE '%*%'
        AND regexp_replace(${expr}, '\\D', '', 'g') NOT LIKE '050%'
        AND regexp_replace(${expr}, '\\D', '', 'g') !~ '(\\d)\\1{7}$'
       THEN regexp_replace(${expr}, '\\D', '', 'g') END)`;
