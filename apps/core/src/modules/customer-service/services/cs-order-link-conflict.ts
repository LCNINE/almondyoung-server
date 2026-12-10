const CS_ORDER_PAIR_INDEX = 'uq_business_links_cs_so_pair';

export function isCsOrderPairConflict(error: unknown): boolean {
  let current = error;

  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const candidate = current as { code?: string; constraint_name?: string; cause?: unknown };
    if (candidate.code === '23505' && candidate.constraint_name === CS_ORDER_PAIR_INDEX) return true;

    current = candidate.cause;
  }

  return false;
}
