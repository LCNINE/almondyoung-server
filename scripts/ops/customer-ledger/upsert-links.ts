import type postgres from 'postgres';
import type { LedgerLink } from './ledger-link-rules';

const CHUNK = 1000;

/**
 * 짝을 넣는다 — 이미 있는 회원이면 코드만 바꾼다(회원이 번호를 바꾼 경우). 파일에 없는 회원의 짝은 지우지 않는다. 한 트랜잭션이다.
 * 돌려주는 값은 넣거나 바꾼 줄 수 — 그대로인 짝도 센다.
 *
 * 넣을 코드마다 영구 삭제 소비자(analytics 의 `LedgerCustomerLinkRepository.forgetMember`)와 같은 잠금을 먼저 잡는다.
 * 그쪽은 «이 코드를 가리키는 회원이 더 없다» 를 세고 코드를 지울 코드에 적는다 — 아직 끝나지 않은 이 올리기의 짝은 그 셈에 안 보인다.
 * 잠금을 잡으면 그쪽이 올리기가 끝나기를 기다렸다가 센다.
 */
export async function upsertLinks(sql: postgres.Sql, links: LedgerLink[]): Promise<number> {
  if (links.length === 0) return 0;
  // 글자 값 순서 — 두 올리기가 겹쳐도 같은 차례로 잡아 서로를 기다리며 멈추지 않는다.
  const codes = [...new Set(links.map((link) => link.customerCode))].sort();
  return sql.begin(async (transaction) => {
    // as: postgres.js 의 TransactionSql 은 타입 선언(Omit)에서 호출 모양을 잃는다. 실행하면 Sql 과 똑같이 부른다.
    const tx = transaction as unknown as postgres.Sql;
    for (let i = 0; i < codes.length; i += CHUNK) {
      // 배열에 든 차례(코드순)로 잠근다 — 잠금 함수(volatile)는 정렬 뒤에 불린다.
      await tx`
        select pg_advisory_xact_lock(hashtext('ledger_customer_links'), hashtext(c.code))
        from unnest(${codes.slice(i, i + CHUNK)}::text[]) with ordinality as c(code, n)
        order by c.n`;
    }
    let upserted = 0;
    for (let i = 0; i < links.length; i += CHUNK) {
      const rows = links.slice(i, i + CHUNK).map((link) => ({ user_id: link.userId, customer_code: link.customerCode }));
      const result = await tx`
        insert into ledger_customer_links ${tx(rows)}
        on conflict (user_id) do update set customer_code = excluded.customer_code`;
      upserted += result.count;
    }
    return upserted;
  });
}
