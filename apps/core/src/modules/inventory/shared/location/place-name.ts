import { sql } from 'drizzle-orm';
import { AnyPgColumn } from 'drizzle-orm/pg-core';

export function placeName(place: Record<'code' | 'displayName' | 'isSystem' | 'systemRole', AnyPgColumn>) {
  return sql<string | null>`case when ${place.systemRole} = 'inbound_default' then '입고존'
    when ${place.isSystem} then coalesce(${place.displayName}, ${place.code})
    else ${place.code} end`;
}
