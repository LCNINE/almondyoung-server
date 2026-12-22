import type postgres from 'postgres';
import type { LedgerLink } from './ledger-link-rules';

const CHUNK = 1000;

/**
 * 짝을 넣는다 — 이미 있는 회원이면 코드만 바꾼다(회원이 번호를 바꾼 경우). 파일에 없는 회원의 짝은 지우지 않는다. 한 트랜잭션이다.
 * `upserted` 는 넣거나 바꾼 줄 수다 — 그대로인 짝도 센다.
 *
 * 코드가 바뀐 회원의 옛 코드는, 올린 뒤 그 코드를 가리키는 짝이 하나도 없고 과거 줄도 하나도 없으면 지울 코드(`ledger_forgotten_codes`)에 적는다.
 * 그런 코드는 다른 어느 목록에도 나오지 않아, 적지 않으면 로컬 대응표의 이름·옛 번호를 지울 길이 없다. `forgotten` 이 그 수다.
 * 과거 줄이 있는 옛 코드는 적지 않는다 — 5년 규칙이 맡는다.
 *
 * 처음에 짝 표를 잠근다(share row exclusive — 읽기는 막지 않는다). 영구 삭제 소비자(analytics 의
 * `LedgerCustomerLinkRepository.forgetMember`)는 «이 코드를 가리키는 회원이 더 없다» 를 세는데, 아직 끝나지 않은 이 올리기의 짝은 그 셈에 안 보인다.
 * 표를 잠그면 그쪽의 삭제가 올리기가 끝나기를 기다리고, 올리기 둘도 서로를 기다린다.
 */
export async function upsertLinks(sql: postgres.Sql, links: LedgerLink[]): Promise<{ upserted: number; forgotten: number }> {
  if (links.length === 0) return { upserted: 0, forgotten: 0 };
  return sql.begin(async (transaction) => {
    // as: postgres.js 의 TransactionSql 은 타입 선언(Omit)에서 호출 모양을 잃는다. 실행하면 Sql 과 똑같이 부른다.
    const tx = transaction as unknown as postgres.Sql;
    await tx`lock table ledger_customer_links in share row exclusive mode`;

    // 코드가 바뀔 회원의 옛 코드 — 잠근 뒤에 읽어 올리는 동안 달라지지 않는다.
    const oldCodes = new Set<string>();
    for (let i = 0; i < links.length; i += CHUNK) {
      const part = links.slice(i, i + CHUNK);
      const newCode = new Map(part.map((link) => [link.userId, link.customerCode]));
      const stored = await tx<{ user_id: string; customer_code: string }[]>`
        select user_id, customer_code from ledger_customer_links where user_id in ${tx(part.map((link) => link.userId))}`;
      for (const row of stored) if (newCode.get(row.user_id) !== row.customer_code) oldCodes.add(row.customer_code);
    }

    let upserted = 0;
    for (let i = 0; i < links.length; i += CHUNK) {
      const rows = links.slice(i, i + CHUNK).map((link) => ({ user_id: link.userId, customer_code: link.customerCode }));
      const result = await tx`
        insert into ledger_customer_links ${tx(rows)}
        on conflict (user_id) do update set customer_code = excluded.customer_code`;
      upserted += result.count;
    }

    let forgotten = 0;
    const candidates = [...oldCodes];
    for (let i = 0; i < candidates.length; i += CHUNK) {
      const result = await tx`
        insert into ledger_forgotten_codes (customer_code)
        select c.code from unnest(${candidates.slice(i, i + CHUNK)}::text[]) as c(code)
        where not exists (select 1 from ledger_customer_links k where k.customer_code = c.code)
          and not exists (select 1 from ledger_import_lines l where l.customer_code = c.code)
        on conflict (customer_code) do update set forgotten_at = now()`;
      forgotten += result.count;
    }
    return { upserted, forgotten };
  });
}
