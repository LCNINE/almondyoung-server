import { and, eq, inArray } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';

/** CS 목적지와 직접 지정 명령은 같은 수취 자격으로 판정한다. */
export const eligibleReturnWarehouse = and(
  inArray(wmsTables.warehouses.type, ['domestic', 'return']),
  eq(wmsTables.warehouses.acceptsReturns, true),
);
