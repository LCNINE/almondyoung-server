import type { MigrationMeta } from 'drizzle-orm/migrator';
import type { MigrationContext } from './migration-policy';

const STOCK_HOLD_MILLIS = 1796179621441;
const STOCK_HOLD_HASH = '857142221986a49329bc030a677de1ac458627dcdbb198a6e1429160a5b84c72';

const SIZE_SQL = `
  SELECT round(c.reltuples)::bigint AS estimated_rows,
         pg_total_relation_size(c.oid) AS total_bytes,
         pg_indexes_size(c.oid) AS index_bytes
  FROM pg_class AS c
  WHERE c.oid = to_regclass('public.fulfillment_order_items')
`;

type Query = (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
type Write = (line: string) => void;

export function shouldReportStockHoldSize(
  checkOnly: boolean,
  context: MigrationContext,
  pending: Pick<MigrationMeta, 'folderMillis' | 'hash'>[],
): boolean {
  return (
    checkOnly &&
    context.stage === 'live' &&
    context.deployment === 'lcnine-services' &&
    context.service === 'core' &&
    pending.some((migration) => migration.folderMillis === STOCK_HOLD_MILLIS && migration.hash === STOCK_HOLD_HASH)
  );
}

function nonnegativeInteger(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** Read catalog estimates only. Never log DB names, row data, SQL, or driver errors. */
export async function maybeReportStockHoldSize(
  checkOnly: boolean,
  context: MigrationContext,
  pending: Pick<MigrationMeta, 'folderMillis' | 'hash'>[],
  coreSlot: number,
  query: Query,
  write: Write,
): Promise<void> {
  if (!shouldReportStockHoldSize(checkOnly, context, pending)) return;

  try {
    const result = await query(SIZE_SQL);
    const row = result.rows[0];
    const estimatedRows = nonnegativeInteger(row?.estimated_rows);
    const totalBytes = nonnegativeInteger(row?.total_bytes);
    const indexBytes = nonnegativeInteger(row?.index_bytes);

    if (totalBytes === null || indexBytes === null) {
      write(JSON.stringify({ step: 'idx185-size', coreSlot, available: 0 }));
      return;
    }

    write(JSON.stringify({ step: 'idx185-size', coreSlot, available: 1, estimatedRows, totalBytes, indexBytes }));
  } catch {
    write(JSON.stringify({ step: 'idx185-size', coreSlot, available: 0 }));
  }
}
