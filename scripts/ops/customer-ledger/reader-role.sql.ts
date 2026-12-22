/**
 * 고객 장부 질의 전용 읽기 계정을 만드는 문장들.
 *
 * 이 계정은 «따로 로그인하는» 계정이다. 앱 계정이 역할만 바꿔 쓰는 방식이면 식 안의 함수로 역할을 되돌릴 수 있다.
 * 읽을 수 있는 것은 `ledger_lines_v` 하나다 — 뷰는 주인의 권한으로 돌기 때문에 밑의 표 권한은 주지 않는다.
 * 여러 번 돌려도 같은 상태가 된다(비밀번호는 매번 다시 적는다).
 *
 * 한계: 모든 계정이 받는 기본 권한(PUBLIC)은 여기서 거두지 않는다 — 다른 서비스가 그 권한에 기대고 있을 수 있다.
 * 그래서 이 계정도 시스템 카탈로그를 읽을 수 있고 같은 서버의 다른 DB 에 접속은 된다(표는 못 읽는다).
 * 식으로는 거기에 닿을 수 없게 식 검사(ledger-expr.ts)가 막는다. 비밀번호가 새면 닿으므로 비밀번호는 Secret 으로만 둔다.
 */
export const LEDGER_READER_ROLE = 'ledger_reader';

const IDENT = /^[a-z_][a-z0-9_]*$/;

const SETTINGS: Record<string, string> = {
  statement_timeout: '10s',
  default_transaction_read_only: 'on',
  max_parallel_workers_per_gather: '0',
  work_mem: '32MB',
  temp_file_limit: '256MB',
  idle_in_transaction_session_timeout: '30s',
  // 질의는 늘 «전체를 훑어 모으는» 꼴이다. 플래너가 고객 집합을 한두 줄로 잘못 어림하면 격자 칸·추이를 겹친 반복문으로 풀어
  // 자사몰 갈래(주문 사실 조인)를 고객 수만큼 다시 계산한다 — 라이브에서 60초를 넘겼다. 겹친 반복문을 끄면 한 번 훑고 끝난다.
  enable_nestloop: 'off',
};

export function readerRoleStatements(database: string, password: string): string[] {
  if (!IDENT.test(database)) throw new Error(`DB 이름이 식별자 모양이 아니다: ${database}`);
  const role = LEDGER_READER_ROLE;
  const quoted = `'${password.replaceAll("'", "''")}'`;
  return [
    `do $do$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} login; end if; end $do$`,
    // 관리형 Postgres(16+)의 관리자 계정은 superuser·replication 속성을 «적는 것» 조차 못 한다(없애는 쪽이어도 permission denied).
    // 그래서 그 둘은 문장에 적지 않고, 붙어 있으면 여기서 멈춘다 — 새로 만든 계정에는 원래 없다.
    `do $do$ begin if exists (select 1 from pg_roles where rolname = '${role}' and (rolsuper or rolreplication or rolbypassrls)) then raise exception '${role} 계정에 높은 권한이 붙어 있다 — 손으로 거둔 뒤 다시 돌릴 것'; end if; end $do$`,
    `alter role ${role} with login nocreatedb nocreaterole noinherit connection limit 2 password ${quoted}`,
    ...Object.entries(SETTINGS).map(([name, value]) => `alter role ${role} set ${name} = '${value}'`),
    `revoke all on all tables in schema public from ${role}`,
    `grant connect on database ${database} to ${role}`,
    `grant usage on schema public to ${role}`,
    `grant select on ledger_lines_v to ${role}`,
  ];
}
