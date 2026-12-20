import { eq } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';

/** 공급처 반품의 수취 목적지는 국내 창고로 한정한다. */
export const domesticReturnWarehouse = eq(wmsTables.warehouses.type, 'domestic');
