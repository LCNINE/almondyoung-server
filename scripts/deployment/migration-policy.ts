import type { MigrationMeta } from 'drizzle-orm/migrator';

export interface AppliedMigration {
  hash: string;
  created_at: string | number;
}

export interface MigrationContext {
  stage: string;
  deployment: string;
  service: string;
}

// Reviewed 2026-11-11: only display-name parentheses matching option_key become brackets.
// No identifier/schema/stock changes; length is unchanged and already-converted rows do not match.
// Keep the original SQL/history immutable. A changed file or another stage requires a new review.
const reviewedDataMigrations = [
  // Add a count-method enum and a constant default without changing stored quantities.
  // Existing rows receive 'counted', which satisfies the new CHECK regardless of line_id.
  // Constraint validation scans existing rows; deployment lock/statement timeouts remain active.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1794794231615,
    hash: '596de3ed3033976609dd0525a3910566850da9d3dccb5febb241b6957bed8e48',
  },
  // Create an empty audit table and add defaulted metadata columns.
  // All existing-table additions have constant defaults (pending / empty text).
  // No amount, identity, existing constraint, or source row is changed or removed.
  // The deployment runner retains lock/statement timeouts; this exact SQL only.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'analytics',
    folderMillis: 1794802680296,
    hash: 'da52b2be0a648e8b65c30962bc6acbc77f2e70b9e93bba218d7efa6b14c3fcbb',
  },
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1794376282138,
    hash: 'ff67f345c15d9dcaefc675bdd4fc714cf9b4de581655f3bfaf0484e617c5a5f4',
  },
  // Six nullable columns without defaults leave existing rows NULL; the new CHECK accepts that state.
  // The CHECK still scans fulfillment_order_items under an ALTER TABLE lock. Verify live size and
  // maintenance timing before merging; lock_timeout (15s) and statement_timeout (10min) remain active.
  // Only this unchanged idx185 SQL in live Core has been reviewed.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1796179621441,
    hash: '857142221986a49329bc030a677de1ac458627dcdbb198a6e1429160a5b84c72',
  },
  // Two new empty tables, five FKs, and four indexes on the new tables only.
  // ON UPDATE in each FK trips the conservative UPDATE pattern. The FKs still take
  // SHARE ROW EXCLUSIVE locks on existing referenced tables; review live timing before merging.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1796191715353,
    hash: '602438ea27b58e327edb936be0f58181fd25b5819fd79bb16906785f9b1c7b45',
  },
  // Two nullable columns without defaults on sales_order_lines, a self-referencing FK, a partial index,
  // and a CHECK that existing rows satisfy (both new columns NULL). ON DELETE/ON UPDATE in the FK and
  // IS NOT NULL in the CHECK trip the conservative patterns. FK validation, the non-concurrent index, and
  // the CHECK each scan sales_order_lines inside the migration transaction (write-blocking, then ACCESS
  // EXCLUSIVE for the CHECK). Verify live size and timing before deploying; lock_timeout and
  // statement_timeout remain active. Only this unchanged SQL in live Core has been reviewed.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1796259923507,
    hash: '486d5ccd646df2b60fec7d45b60aa2131c8c9b8bbd677130fc5130754300f9c7',
  },
  // A new enum, an empty corrections table with four FKs and two indexes, two nullable columns on
  // sellmate_waybills, and a CHECK that existing rows satisfy (voided_at/voided_by both NULL).
  // DROP NOT NULL on upload_id only relaxes a constraint — old Core keeps inserting with an upload_id and
  // its ON CONFLICT (tracking_no) still hits the unchanged unique index. ON DELETE/ON UPDATE in the FKs trip
  // the conservative pattern. The CHECK scans sellmate_waybills under ACCESS EXCLUSIVE; the FKs take
  // SHARE ROW EXCLUSIVE on sellmate_waybills and sales_orders. lock_timeout and statement_timeout remain active.
  // Only this unchanged idx194 SQL in live Core has been reviewed.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1796779765559,
    hash: 'c6e81a154c35d1f235ae64f4866460b2b83e9dc340b656f241e508e621a54b47',
  },
  // 상품 버전에 상수 기본값 컬럼 둘, 주문 줄에 nullable UUID 컬럼 둘만 추가한다.
  // 기존 앱은 새 컬럼을 읽지 않고 새 앱은 옛 행의 기본값을 읽는다. NOT NULL이 보수 정책에 걸리므로
  // 운영 Core의 이 SQL 해시만 검토한다. ALTER TABLE 잠금은 배포기의 제한 시간을 따른다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1796872264682,
    hash: '84e3fc8bec006fae969e6761bfbf6f18970b92737f2c9ecd2246c291ab4cb578',
  },
  // 위탁 송장 전달 기록에 상수 기본값 컬럼 둘과 그 값을 묶는 CHECK 둘만 추가한다. 기존 행은 기본값이
  // CHECK 를 만족하고, 기존 앱은 새 컬럼을 읽지 않는다. NOT NULL 이 보수 정책에 걸리므로 운영 Core 의
  // 이 SQL 해시만 검토한다. CHECK 추가는 ACCESS EXCLUSIVE 잠금 아래 표를 한 번 훑는다 — 기록 라우트가
  // 없던 동안 쓰기 경로가 없어 행이 적을 것으로 보지만 운영 행 수는 배포 전 크기 확인으로 본다.
  // 잠금은 배포기의 제한 시간을 따른다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1797300546300,
    hash: '3ad7d50c805893e5dc54359371ebde9b84ca0708fefa8fae56f52b5c83a30af4',
  },
  // 셀메이트 업로드 송장의 고유 인덱스를 (번호) 에서 (번호, 주문) 으로 바꾼다 — 합포장이면 한 번호가 여러 주문에 붙는다.
  // 행·컬럼은 건드리지 않고, 옛 인덱스가 막던 쌍은 새 인덱스도 막으므로 기존 행이 새 인덱스를 어기지 않는다.
  // 옛 Core 는 ON CONFLICT (tracking_no) 라 이 마이그 뒤엔 업로드가 깨진다 — 반드시 deploy → migrate.
  // 새 Core 는 대상 없는 ON CONFLICT 라 두 인덱스 어느 쪽에서도 돈다. 고유 인덱스 생성은 표를 한 번 훑으며 쓰기를 막는다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1797382793384,
    hash: '30f7afe0f63ea7b3fa6f657d58231f30761db8739bcacf824488a9f38ab3983f',
  },
  // 빈 공급처 배송확인 기록 표(FK 둘·고유 인덱스 하나)와 반품의 nullable 목적지 창고 칸(FK 하나)만 추가한다.
  // 기존 행·컬럼·제약은 바꾸지 않고, 옛 Core 는 새 표와 칸을 읽지 않는다. FK 의 ON DELETE/ON UPDATE 가
  // 보수 정책에 걸린다. 새 칸 FK 검증은 customer_returns 를 한 번 훑지만 값이 전부 NULL 이고, FK 들은
  // shipments·dispatch_attempts·warehouses·customer_returns 에 SHARE ROW EXCLUSIVE 를 잠깐 잡는다.
  // 잠금은 배포기의 제한 시간을 따른다. 운영 Core 의 이 SQL 해시만 검토한다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1797566151613,
    hash: 'c953c82bd44b5ada1c08653e69feee6b737a2a4457be88d3af2583b9af5e6b09',
  },
  // 반품 수취 설정을 기본 false 로 추가하고 기존 국내 판매 창고만 켠다.
  // 새 창고는 명시적으로 설정하기 전까지 후보에서 빠진다. UPDATE 는 warehouses 만 훑는다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1797816653742,
    hash: '9d117331fe270bc4ab7190c73340af4230c57bf67f5166161355a963ec68a04e',
  },
  // 빈 송장 출력 요청 표(FK 하나·CHECK 셋·인덱스 셋)만 만든다. 기존 행·컬럼·제약은 바꾸지 않고,
  // 옛 Core 는 새 표를 읽지 않는다. FK 의 ON DELETE/ON UPDATE 가 보수 정책에 걸린다.
  // FK 는 shipments 에 SHARE ROW EXCLUSIVE 를 잠깐 잡는다. 잠금은 배포기의 제한 시간을 따른다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1798611462195,
    hash: 'e2a5f3320fecd5202514e9a89c8367234656f5891b45f2048579d0be50c33166',
  },
  // 빈 환불 대기 표(FK 하나·CHECK 둘·인덱스 셋)만 만든다. 기존 행·컬럼·제약은 바꾸지 않고,
  // 옛 Core 는 새 표를 읽지 않는다. FK 의 ON DELETE/ON UPDATE 가 보수 정책에 걸린다.
  // FK 는 sales_orders 에 SHARE ROW EXCLUSIVE 를 잠깐 잡는다. 잠금은 배포기의 제한 시간을 따른다.
  {
    stage: 'live',
    deployment: 'lcnine-services',
    service: 'core',
    folderMillis: 1798677939991,
    hash: 'e8683c57055e884d3cff6c57d42023d6d33e3d42578bdc17853437b1404769b8',
  },
];

export class MigrationReviewRequiredError extends Error {
  readonly reason = 'MAINTENANCE_REVIEW_REQUIRED';

  constructor(readonly migrationTimestamp: number) {
    super(`Migration ${migrationTimestamp} needs an explicit maintenance review before deployment`);
  }
}

/** Match the entire recorded prefix, not just the latest timestamp. */
export function pendingMigrations(files: MigrationMeta[], applied: AppliedMigration[]): MigrationMeta[] {
  if (files.some((file, index) => index > 0 && file.folderMillis <= files[index - 1].folderMillis)) {
    throw new Error('Migration journal must have strictly increasing timestamps');
  }

  const history = [...applied].sort((a, b) => Number(a.created_at) - Number(b.created_at));
  for (const [index, row] of history.entries()) {
    const file = files[index];
    if (!file || file.folderMillis !== Number(row.created_at) || file.hash !== row.hash) {
      throw new Error('Migration history differs from the repository; administrator reconciliation is required');
    }
  }

  return files.slice(history.length);
}

/** Additive SQL or an exact, context-scoped reviewed exception. Not a SQL safety proof. */
export function assertAdditiveMigrations(files: MigrationMeta[], context?: MigrationContext): void {
  const unsafe =
    /\b(drop|truncate|delete|update|rename)\b|\balter\s+(?:column\s+)?[^;]*\b(?:type|set\s+not\s+null)\b|\badd\b[^;]*\bnot\s+null\b|\b(?:do|execute|call)\b/i;

  for (const file of files) {
    const reviewed = reviewedDataMigrations.some(
      (entry) =>
        entry.stage === context?.stage &&
        entry.deployment === context?.deployment &&
        entry.service === context?.service &&
        entry.folderMillis === file.folderMillis &&
        entry.hash === file.hash,
    );
    if (reviewed) continue;

    for (const statement of file.sql) {
      // Strip comments, but deliberately retain quoted strings and function bodies.
      // False positives require review; silently missing dynamic SQL is worse.
      const text = statement.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
      if (unsafe.test(text)) {
        throw new MigrationReviewRequiredError(file.folderMillis);
      }
    }
  }
}
