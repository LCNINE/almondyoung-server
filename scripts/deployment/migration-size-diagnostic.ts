import type { MigrationMeta } from 'drizzle-orm/migrator';
import type { MigrationContext } from './migration-policy';

/**
 * Reviewed migrations that scan an existing table. Each entry reports catalog size estimates for its table
 * only while that exact SQL (time + hash) is pending in a live services Core check-only run.
 * The relation is a constant here, never input.
 */
const REVIEWED_SIZE_TARGETS = [
  {
    step: 'idx185-size',
    folderMillis: 1796179621441,
    hash: '857142221986a49329bc030a677de1ac458627dcdbb198a6e1429160a5b84c72',
    relation: 'public.fulfillment_order_items',
  },
  // FK validation, a non-concurrent index, and a CHECK each scan sales_order_lines in one transaction.
  {
    step: 'idx188-size',
    folderMillis: 1796259923507,
    hash: '486d5ccd646df2b60fec7d45b60aa2131c8c9b8bbd677130fc5130754300f9c7',
    relation: 'public.sales_order_lines',
  },
  // ADD COLUMN 잠금 범위를 배포 전에 카탈로그 추정치로 확인한다. 행 값은 읽지 않는다.
  {
    step: 'idx195-product-versions-size',
    folderMillis: 1796872264682,
    hash: '84e3fc8bec006fae969e6761bfbf6f18970b92737f2c9ecd2246c291ab4cb578',
    relation: 'public.product_master_versions',
  },
  {
    step: 'idx195-order-lines-size',
    folderMillis: 1796872264682,
    hash: '84e3fc8bec006fae969e6761bfbf6f18970b92737f2c9ecd2246c291ab4cb578',
    relation: 'public.sales_order_lines',
  },
  // CHECK 추가가 잠금 아래 훑는 표의 크기를 배포 전에 카탈로그 추정치로 확인한다. 행 값은 읽지 않는다.
  {
    step: 'idx199-consignment-handovers-size',
    folderMillis: 1797300546300,
    hash: '3ad7d50c805893e5dc54359371ebde9b84ca0708fefa8fae56f52b5c83a30af4',
    relation: 'public.consignment_waybill_handovers',
  },
  // 고유 인덱스 생성이 쓰기를 막고 훑는 표의 크기를 배포 전에 카탈로그 추정치로 확인한다. 행 값은 읽지 않는다.
  {
    step: 'idx200-sellmate-waybills-size',
    folderMillis: 1797382793384,
    hash: '30f7afe0f63ea7b3fa6f657d58231f30761db8739bcacf824488a9f38ab3983f',
    relation: 'public.sellmate_waybills',
  },
  // 인덱스 두 개를 만드는 동안 재고 이벤트 쓰기가 기다린다. 배포 전에 카탈로그 추정치로 확인한다. 행 값은 읽지 않는다.
  {
    step: 'idx205-stock-events-size',
    folderMillis: 1797820515837,
    hash: 'b2be5523b14a72cd2eec164201c01ba50a828775c316ed78d14071de9469cbaf',
    relation: 'public.stock_events',
  },
] as const;

type SizeTarget = (typeof REVIEWED_SIZE_TARGETS)[number];

const sizeSql = (relation: SizeTarget['relation']) => `
  SELECT round(c.reltuples)::bigint AS estimated_rows,
         pg_total_relation_size(c.oid) AS total_bytes,
         pg_indexes_size(c.oid) AS index_bytes
  FROM pg_class AS c
  WHERE c.oid = to_regclass('${relation}')
`;

type Query = (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
type Write = (line: string) => void;

export function sizeTargetsToReport(
  checkOnly: boolean,
  context: MigrationContext,
  pending: Pick<MigrationMeta, 'folderMillis' | 'hash'>[],
): SizeTarget[] {
  if (
    !checkOnly ||
    context.stage !== 'live' ||
    context.deployment !== 'lcnine-services' ||
    context.service !== 'core'
  ) {
    return [];
  }
  return REVIEWED_SIZE_TARGETS.filter((target) =>
    pending.some((migration) => migration.folderMillis === target.folderMillis && migration.hash === target.hash),
  );
}

function nonnegativeInteger(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

async function reportSize(target: SizeTarget, coreSlot: number, query: Query, write: Write): Promise<void> {
  try {
    const result = await query(sizeSql(target.relation));
    const row = result.rows[0];
    const estimatedRows = nonnegativeInteger(row?.estimated_rows);
    const totalBytes = nonnegativeInteger(row?.total_bytes);
    const indexBytes = nonnegativeInteger(row?.index_bytes);

    if (totalBytes === null || indexBytes === null) {
      write(JSON.stringify({ step: target.step, coreSlot, available: 0 }));
      return;
    }

    write(JSON.stringify({ step: target.step, coreSlot, available: 1, estimatedRows, totalBytes, indexBytes }));
  } catch {
    write(JSON.stringify({ step: target.step, coreSlot, available: 0 }));
  }
}

/** Read catalog estimates only. Never log DB names, row data, SQL, or driver errors. */
export async function maybeReportMigrationSizes(
  checkOnly: boolean,
  context: MigrationContext,
  pending: Pick<MigrationMeta, 'folderMillis' | 'hash'>[],
  coreSlot: number,
  query: Query,
  write: Write,
): Promise<void> {
  for (const target of sizeTargetsToReport(checkOnly, context, pending)) {
    await reportSize(target, coreSlot, query, write);
  }
}
