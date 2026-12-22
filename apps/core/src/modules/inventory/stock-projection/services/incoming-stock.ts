export interface IncomingStock {
  incomingDate: string | null;
  incomingApproximate: boolean;
  incomingQuantity: number;
}

export function skuWarehouseKey(skuId: string, warehouseId: string): string {
  return `${skuId}:${warehouseId}`;
}

function earliestFrom(
  schedules: Array<{ date: string | null; approximate: boolean }>,
  today: string,
): { date: string; approximate: boolean } | null {
  let earliest: { date: string; approximate: boolean } | null = null;

  for (const { date, approximate } of schedules) {
    if (date === null || date < today) {
      continue;
    }

    if (earliest === null || date < earliest.date) {
      earliest = { date, approximate };
    } else if (date === earliest.date) {
      earliest.approximate ||= approximate;
    }
  }

  return earliest;
}

export function incomingOf(input: {
  manual: Array<{ date: string; approximate: boolean }>;
  arrivals: Array<{ date: string | null; quantity: number; approximate: boolean }>;
  today: string;
}): IncomingStock {
  const incomingQuantity = input.arrivals.reduce((sum, arrival) => sum + arrival.quantity, 0);
  const next = earliestFrom(input.manual, input.today) ?? earliestFrom(input.arrivals, input.today);

  return {
    incomingDate: next?.date ?? null,
    incomingApproximate: next?.approximate ?? false,
    incomingQuantity,
  };
}
