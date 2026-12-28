const openWrites = new Map<string, Set<Promise<unknown>>>();

export class WriteBlocked extends Error {}

export async function trackWrite<T>(
  masterId: string,
  assertWritable: () => void,
  request: () => Promise<T>
): Promise<T> {
  assertWritable();
  const write = request();
  const writes = openWrites.get(masterId) ?? new Set();
  openWrites.set(masterId, writes.add(write));

  try {
    return await write;
  } finally {
    writes.delete(write);

    if (writes.size === 0) {
      openWrites.delete(masterId);
    }
  }
}

export async function waitForWrites(masterId: string): Promise<void> {
  while (openWrites.has(masterId)) {
    await Promise.allSettled(openWrites.get(masterId) ?? []);
  }
}
