import { SQL, sql } from 'drizzle-orm';

const PG_LOCK_NOT_AVAILABLE = '55P03';
const REARM_AFTER_MS = 50;
const MAX_CAUSE_DEPTH = 5;

export type LockTx = { execute: (statement: SQL) => PromiseLike<unknown> };

function isLockTimeout(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return false;
    }

    if ('code' in current && current.code === PG_LOCK_NOT_AVAILABLE) {
      return true;
    }

    current = 'cause' in current ? current.cause : undefined;
  }

  return false;
}

function readSetting(rows: unknown): string {
  const list: unknown[] = Array.isArray(rows) ? rows : [];
  const row = list[0];

  return typeof row === 'object' && row !== null && 'value' in row && typeof row.value === 'string' ? row.value : '0';
}

export class LockWait {
  private readonly deadline: number;
  private previous: string | null = null;
  private armedAt = 0;

  constructor(
    private readonly tx: LockTx,
    waitMs: number,
    private readonly refuse: () => Error,
    private readonly now: () => number = Date.now,
  ) {
    this.deadline = now() + waitMs;
  }

  async take<T>(lock: () => PromiseLike<T>): Promise<T> {
    await this.arm();

    try {
      return await lock();
    } catch (error) {
      throw isLockTimeout(error) ? this.refuse() : error;
    }
  }

  async release(): Promise<void> {
    if (this.previous === null) {
      return;
    }

    await this.tx.execute(sql`SELECT set_config('lock_timeout', ${this.previous}, true)`);
    this.previous = null;
  }

  private async arm(): Promise<void> {
    const startedAt = this.now();

    if (this.previous !== null && startedAt - this.armedAt < REARM_AFTER_MS) {
      return;
    }

    const remaining = Math.floor(this.deadline - startedAt);

    if (remaining <= 0) {
      throw this.refuse();
    }

    if (this.previous === null) {
      this.previous = readSetting(await this.tx.execute(sql`SELECT current_setting('lock_timeout') AS value`));
    }

    await this.tx.execute(sql`SELECT set_config('lock_timeout', ${String(remaining)}, true)`);
    this.armedAt = this.now();
  }
}
