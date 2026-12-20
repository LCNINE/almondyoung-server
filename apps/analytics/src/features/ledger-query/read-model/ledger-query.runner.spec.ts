import { ServiceUnavailableError, TooManyRequestsError } from '@app/shared';
import { parseLedgerSpec } from '../domain/ledger-spec';
import { LEDGER_QUEUE_LIMIT, LedgerQueryRunner } from './ledger-query.runner';

const spec = parseLedgerSpec({ entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' });

describe('LedgerQueryRunner (DB 없음)', () => {
  const saved = process.env.LEDGER_READER_DATABASE_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.LEDGER_READER_DATABASE_URL;
    else process.env.LEDGER_READER_DATABASE_URL = saved;
  });

  it('접속 정보가 없으면 꺼져 있다고 답한다', async () => {
    delete process.env.LEDGER_READER_DATABASE_URL;
    const runner = new LedgerQueryRunner();
    await expect(runner.run(spec, { zoom: 'm', bin: null })).rejects.toThrow(ServiceUnavailableError);
    await expect(runner.list(spec, { bin: null })).rejects.toThrow(ServiceUnavailableError);
  });

  it('기다리는 줄이 한도를 넘으면 더 받지 않는다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = LedgerQueryRunner.forTest({ url: 'postgresql://unused', execute: async () => gate.then(() => ({ result: null })) });
    const running = Array.from({ length: LEDGER_QUEUE_LIMIT + 1 }, () => runner.run(spec, { zoom: 'm', bin: null }).catch((e: unknown) => e));
    await expect(runner.run(spec, { zoom: 'm', bin: null })).rejects.toThrow(TooManyRequestsError);
    release();
    await Promise.all(running);
    // 줄이 빠지면 다시 받는다.
    await expect(runner.run(spec, { zoom: 'm', bin: null })).resolves.toBeDefined();
  });
});
