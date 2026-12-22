import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { assertAdditiveMigrations, pendingMigrations } from './migration-policy';

const liveCore = { stage: 'live', deployment: 'lcnine-services', service: 'core' };
const skuRename = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
  (migration) => migration.folderMillis === 1794376282138,
)!;

const file = (time: number, sql = 'ALTER TABLE orders ADD COLUMN note text;') => ({
  folderMillis: time,
  hash: `hash-${time}`,
  bps: true,
  sql: [sql],
});

describe('deployment migration policy', () => {
  it('only selects pending migrations, including an unchanged source deployment', () => {
    expect(pendingMigrations([file(1), file(2)], [{ created_at: 1, hash: 'hash-1' }])).toEqual([file(2)]);
    expect(pendingMigrations([file(1)], [{ created_at: 1, hash: 'hash-1' }])).toEqual([]);
  });

  it.each([
    [{ created_at: 1, hash: 'edited' }],
    [{ created_at: 2, hash: 'hash-2' }],
    [{ created_at: 3, hash: 'hash-3' }],
  ])('blocks edited, missing, or newer migration history: %j', (history) => {
    expect(() => pendingMigrations([file(1), file(2)], [history])).toThrow('history');
  });

  it('rejects unordered journal entries', () => {
    expect(() => pendingMigrations([file(2), file(1)], [])).toThrow('increasing');
  });

  it('allows additive changes and ignores comments', () => {
    expect(() =>
      assertAdditiveMigrations([file(1, '-- DROP TABLE example\nALTER TABLE orders ADD COLUMN note text;')]),
    ).not.toThrow();
  });

  it('allows the reviewed SKU display-name conversion from the real journal in live Core', () => {
    expect(skuRename).toBeDefined();
    expect(() => assertAdditiveMigrations([skuRename], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'dev' },
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'user-service' },
  ])('does not extend the review to another execution context: %j', (context) => {
    expect(() => assertAdditiveMigrations([skuRename], context)).toThrow('maintenance review');
  });

  it('does not approve a changed SQL file or journal timestamp', () => {
    const changedSql = `${skuRename.sql.join('--> statement-breakpoint')}\nDELETE FROM skus;`;
    const changed = {
      ...skuRename,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...skuRename, folderMillis: 1794376282139 }], liveCore)).toThrow(
      'maintenance review',
    );
  });

  it('still reviews every other pending migration after the approved file', () => {
    expect(() => assertAdditiveMigrations([skuRename, file(1794376282139, 'DELETE FROM skus;')], liveCore)).toThrow(
      '1794376282139',
    );
  });

  it.each([
    'DROP TABLE orders;',
    'TRUNCATE orders;',
    'DELETE FROM orders;',
    "UPDATE orders SET note = 'changed';",
    'ALTER TABLE orders RENAME COLUMN x TO y;',
    'ALTER TABLE orders ALTER COLUMN x TYPE integer;',
    'ALTER TABLE orders ALTER COLUMN x SET NOT NULL;',
    'ALTER TABLE orders ADD COLUMN x text NOT NULL;',
    'DO $$ BEGIN EXECUTE something; END $$;',
  ])('blocks a contract or data operation: %s', (sql) => {
    expect(() => assertAdditiveMigrations([file(1, sql)])).toThrow('maintenance review');
  });
});

describe('return warehouse setting migration', () => {
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1797816653742,
  )!;

  it('enables only existing domestic selling warehouses in the reviewed Core migration', () => {
    expect(migration).toBeDefined();
    expect(migration.sql).toHaveLength(2);
    expect(migration.sql[0]).toContain('DEFAULT false NOT NULL');
    expect(migration.sql[1]).toContain('WHERE "type" = \'domestic\' AND "is_sellable" = true');
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([migration], { ...liveCore, stage: 'demo' })).toThrow('maintenance review');
  });
});

describe('revenue review metadata migration', () => {
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/analytics/drizzle') }).find(
    (entry) => entry.folderMillis === 1794802680296,
  )!;
  const context = { stage: 'live', deployment: 'lcnine-services', service: 'analytics' };

  it('allows only the reviewed defaulted metadata columns and audit table in live analytics', () => {
    expect(migration).toBeDefined();
    expect(() => assertAdditiveMigrations([migration], context)).not.toThrow();
    expect(() => assertAdditiveMigrations([migration], { ...context, stage: 'demo' })).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([migration], { ...context, service: 'core' })).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], context)).toThrow('maintenance review');
    expect(() =>
      assertAdditiveMigrations([{ ...migration, folderMillis: migration.folderMillis + 1 }], context),
    ).toThrow('maintenance review');
    const additions = migration.sql.filter((statement) => statement.includes('ADD COLUMN'));
    expect(additions).toHaveLength(5);
    expect(additions.every((statement) => /DEFAULT '(pending|)' NOT NULL/.test(statement))).toBe(true);
    expect(migration.sql.join(' ')).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i);
  });
});

describe('count method additive migration review', () => {
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1794794231615,
  )!;
  const context = { stage: 'live', deployment: 'lcnine-services', service: 'core' };
  it('accepts only the reviewed SQL and context while keeping other changes blocked', () => {
    expect(() => assertAdditiveMigrations([migration], context)).not.toThrow();
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], context)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([migration], { ...context, stage: 'demo' })).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([migration], { ...context, service: 'analytics' })).toThrow(
      'maintenance review',
    );
    expect(migration.sql.join(' ')).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i);
    expect(migration.sql.join(' ')).toContain("DEFAULT 'counted' NOT NULL");
  });
});

describe('stock hold state migration review', () => {
  const timestamp = 1796179621441;
  const hash = '857142221986a49329bc030a677de1ac458627dcdbb198a6e1429160a5b84c72';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only the reviewed seven statements in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql).toHaveLength(7);

    const statements = migration.sql.map((statement) => statement.trim());
    expect(statements.slice(0, 6).every((statement) => /ADD COLUMN/.test(statement))).toBe(true);
    expect(statements.slice(0, 6).every((statement) => !/DEFAULT|NOT NULL/i.test(statement))).toBe(true);
    expect(statements[6]).toContain('ADD CONSTRAINT "ck_fulfillment_order_items_allocation_exclude_prior_tier" CHECK');
    expect(statements.join(' ')).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other contexts behind maintenance review: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('keeps changed SQL, timestamp, and later unsafe migrations blocked', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM fulfillment_order_items;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
    expect(() => assertAdditiveMigrations([migration, file(timestamp + 1, 'DELETE FROM orders;')], liveCore)).toThrow(
      String(timestamp + 1),
    );
  });
});

describe('product addon columns migration review', () => {
  const timestamp = 1796872264682;
  const hash = '84e3fc8bec006fae969e6761bfbf6f18970b92737f2c9ecd2246c291ab4cb578';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only four additive columns in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql.map((statement) => statement.trim())).toEqual([
      `ALTER TABLE "product_master_versions" ADD COLUMN "addons" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
      'ALTER TABLE "product_master_versions" ADD COLUMN "is_addon_only" boolean DEFAULT false NOT NULL;',
      'ALTER TABLE "sales_order_lines" ADD COLUMN "addon_group_key" uuid;',
      'ALTER TABLE "sales_order_lines" ADD COLUMN "addon_of_key" uuid;',
    ]);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other deployment targets blocked: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('blocks changed SQL, hash, and journal timestamp', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM sales_order_lines;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
  });
});

describe('consignment waybill handover migration review', () => {
  const timestamp = 1796191715353;
  const hash = '602438ea27b58e327edb936be0f58181fd25b5819fd79bb16906785f9b1c7b45';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only two new tables, five foreign keys, and four new-table indexes in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql).toHaveLength(11);

    const statements = migration.sql.map((statement) => statement.trim());
    expect(statements.slice(0, 2).every((statement) => statement.startsWith('CREATE TABLE'))).toBe(true);
    expect(
      statements
        .slice(2, 7)
        .every((statement) => statement.includes('ADD CONSTRAINT') && statement.includes('FOREIGN KEY')),
    ).toBe(true);
    expect(
      statements.slice(2, 7).every((statement) => statement.includes('ON DELETE') && statement.includes('ON UPDATE')),
    ).toBe(true);
    expect(statements.slice(7).every((statement) => statement.startsWith('CREATE INDEX'))).toBe(true);
    expect(statements.join(' ')).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE [^;]+ SET)\b/i);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other contexts behind maintenance review: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('keeps changed SQL, hash, timestamp, and later unsafe migrations blocked', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM sales_orders;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
    expect(() => assertAdditiveMigrations([migration, file(timestamp + 1, 'DELETE FROM orders;')], liveCore)).toThrow(
      String(timestamp + 1),
    );
  });
});

describe('extra send line columns migration review', () => {
  const timestamp = 1796259923507;
  const hash = '486d5ccd646df2b60fec7d45b60aa2131c8c9b8bbd677130fc5130754300f9c7';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only two nullable columns, a self foreign key, a partial index, and a CHECK in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql).toHaveLength(5);

    const statements = migration.sql.map((statement) => statement.trim());
    expect(
      statements.slice(0, 2).every((statement) => /^ALTER TABLE "sales_order_lines" ADD COLUMN/.test(statement)),
    ).toBe(true);
    expect(statements.slice(0, 2).every((statement) => !/DEFAULT|NOT NULL/i.test(statement))).toBe(true);
    expect(statements[2]).toContain('FOREIGN KEY ("resend_of_line_id") REFERENCES "public"."sales_order_lines"("id")');
    expect(statements[3]).toMatch(/^CREATE INDEX "idx_sales_order_lines_resend_of"/);
    expect(statements[4]).toContain('ADD CONSTRAINT "ck_sales_order_lines_extra_send" CHECK');
    expect(statements.join(' ')).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE [^;]+ SET)\b/i);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other contexts behind maintenance review: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('keeps changed SQL, hash, timestamp, and later unsafe migrations blocked', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM sales_order_lines;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
    expect(() => assertAdditiveMigrations([migration, file(timestamp + 1, 'DELETE FROM orders;')], liveCore)).toThrow(
      String(timestamp + 1),
    );
  });
});

describe('sellmate waybill corrections migration review', () => {
  const timestamp = 1796779765559;
  const hash = 'c6e81a154c35d1f235ae64f4866460b2b83e9dc340b656f241e508e621a54b47';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only the corrections table, a relaxed upload_id, two nullable columns, and a CHECK in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql).toHaveLength(12);

    const statements = migration.sql.map((statement) => statement.trim());
    expect(statements[0]).toMatch(/^CREATE TYPE "public"\."sellmate_waybill_correction_kind" AS ENUM/);
    expect(statements[1]).toMatch(/^CREATE TABLE "sellmate_waybill_corrections"/);
    expect(statements[2]).toBe('ALTER TABLE "sellmate_waybills" ALTER COLUMN "upload_id" DROP NOT NULL;');
    expect(
      statements.slice(3, 5).every((statement) => /^ALTER TABLE "sellmate_waybills" ADD COLUMN/.test(statement)),
    ).toBe(true);
    expect(statements.slice(3, 5).every((statement) => !/DEFAULT|NOT NULL/i.test(statement))).toBe(true);
    expect(statements.slice(5, 9).every((statement) => statement.includes('FOREIGN KEY'))).toBe(true);
    expect(
      statements.slice(9, 11).every((statement) => /^CREATE INDEX "idx_sellmate_waybill_corrections_/.test(statement)),
    ).toBe(true);
    expect(statements[11]).toContain('ADD CONSTRAINT "ck_sellmate_waybills_voided" CHECK');
    // 이 마이그가 지우는 것은 NOT NULL 제약 하나뿐이다 — 테이블·컬럼·행을 지우지 않는다
    expect(statements.filter((statement) => /\bDROP\b/i.test(statement))).toEqual([statements[2]]);
    expect(statements.join(' ')).not.toMatch(/\b(TRUNCATE|DELETE FROM|UPDATE [^;]+ SET|RENAME)\b/i);
    expect(statements.join(' ')).not.toContain('uq_sellmate_waybills_tracking');
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other contexts behind maintenance review: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('keeps changed SQL, hash, timestamp, and later unsafe migrations blocked', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDROP TABLE sellmate_waybills;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
    expect(() => assertAdditiveMigrations([migration, file(timestamp + 1, 'DELETE FROM orders;')], liveCore)).toThrow(
      String(timestamp + 1),
    );
  });
});

describe('consignment handover method and kind migration review', () => {
  const timestamp = 1797300546300;
  const hash = '3ad7d50c805893e5dc54359371ebde9b84ca0708fefa8fae56f52b5c83a30af4';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only two constant-default columns and two checks in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql.map((statement) => statement.trim())).toEqual([
      `ALTER TABLE "consignment_waybill_handovers" ADD COLUMN "method" varchar(16) DEFAULT 'other' NOT NULL;`,
      `ALTER TABLE "consignment_waybill_handovers" ADD COLUMN "kind" varchar(16) DEFAULT 'handover' NOT NULL;`,
      `ALTER TABLE "consignment_waybill_handovers" ADD CONSTRAINT "ck_consignment_waybill_handovers_method" CHECK ("consignment_waybill_handovers"."method" IN ('excel','messenger','email','phone','other'));`,
      `ALTER TABLE "consignment_waybill_handovers" ADD CONSTRAINT "ck_consignment_waybill_handovers_kind" CHECK ("consignment_waybill_handovers"."kind" IN ('handover','revoke'));`,
    ]);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other deployment targets blocked: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('blocks changed SQL, hash, and journal timestamp', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM consignment_waybill_handovers;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
  });
});

describe('sellmate waybill shared tracking migration review', () => {
  const timestamp = 1797382793384;
  const hash = '30f7afe0f63ea7b3fa6f657d58231f30761db8739bcacf824488a9f38ab3983f';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only swapping the tracking unique index for a tracking+order one in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql.map((statement) => statement.trim())).toEqual([
      'DROP INDEX "uq_sellmate_waybills_tracking";',
      'CREATE UNIQUE INDEX "uq_sellmate_waybills_tracking_order" ON "sellmate_waybills" USING btree ("tracking_no","sales_order_id");',
    ]);
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other deployment targets blocked: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('blocks changed SQL, hash, and journal timestamp', () => {
    const changedSql = `${migration.sql.join('--> statement-breakpoint')}\nDELETE FROM sellmate_waybills;`;
    const changed = {
      ...migration,
      sql: changedSql.split('--> statement-breakpoint'),
      hash: createHash('sha256').update(changedSql).digest('hex'),
    };

    expect(() => assertAdditiveMigrations([changed], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
  });
});

describe('label queue lines migration review', () => {
  const timestamp = 1797829864399;
  const hash = 'ba9dc30eee0e6de6d0361ef3e51ca0ecd5390c2b664a8fc1f0bf5a2fac2d25ed';
  const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === timestamp,
  )!;

  it('allows only the new empty table and its SKU foreign key in live Core', () => {
    expect(migration).toBeDefined();
    expect(migration.hash).toBe(hash);
    expect(migration.sql).toHaveLength(2);
    expect(migration.sql[0].trim()).toMatch(/^CREATE TABLE "label_queue_lines" \(/);
    expect(migration.sql[1].trim()).toMatch(
      /^ALTER TABLE "label_queue_lines" ADD CONSTRAINT .* FOREIGN KEY \("sku_id"\)/,
    );
    expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  });

  it.each([
    undefined,
    { ...liveCore, stage: 'demo' },
    { ...liveCore, deployment: 'lcnine-auth' },
    { ...liveCore, service: 'analytics' },
  ])('keeps other deployment targets blocked: %j', (context) => {
    expect(() => assertAdditiveMigrations([migration], context)).toThrow('maintenance review');
  });

  it('blocks a changed hash or journal timestamp', () => {
    expect(() => assertAdditiveMigrations([{ ...migration, hash: 'changed' }], liveCore)).toThrow('maintenance review');
    expect(() => assertAdditiveMigrations([{ ...migration, folderMillis: timestamp + 1 }], liveCore)).toThrow(
      'maintenance review',
    );
  });
});
