import { sql, type InferSelectModel } from 'drizzle-orm';
import { boolean, check, integer, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { skus } from '../schema/inventory.schema';

export const labelQueueLines = pgTable(
  'label_queue_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    received: boolean('received').notNull(),
    copies: integer('copies').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_label_queue_lines_sku_received').on(table.skuId, table.received),
    check('ck_label_queue_lines_copies_positive', sql`${table.copies} > 0`),
  ],
);

export type LabelQueueLine = InferSelectModel<typeof labelQueueLines>;
