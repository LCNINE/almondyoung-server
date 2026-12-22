import { defineConfig } from 'drizzle-kit';
import { config } from 'dotenv';

config({ path: './apps/core/.env' });

export default defineConfig({
  schema: [
    './apps/core/src/modules/catalog/schema/catalog.schema.ts',
    './apps/core/src/modules/inventory/schema/inventory.schema.ts',
    './apps/core/src/modules/inventory/label-queue/label-queue.schema.ts',
    './apps/core/src/modules/library/schema/library.schema.ts',
    './apps/core/src/modules/customer-service/schema/customer-service.schema.ts',
    './apps/core/src/modules/archive/schema/archive.schema.ts',
    './apps/core/src/modules/print-order/schema/print-order.schema.ts',
    './libs/events/src/outbox/outbox.schema.ts',
    './libs/events/src/tracking/tracking.schema.ts',
    './libs/events/src/dead-letter/dead-letter.schema.ts',
    './libs/cron-once/src/cron-runs.schema.ts',
  ],
  out: './apps/core/drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL || '',
  },
  schemaFilter: ['public', 'event'],
  migrations: { prefix: 'supabase' },
});
