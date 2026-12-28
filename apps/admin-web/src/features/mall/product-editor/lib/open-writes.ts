const openWrites = new Map<string, Set<Promise<unknown>>>();

export async function trackWrite<T>(
  masterId: string,
  write: Promise<T>
): Promise<T> {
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
