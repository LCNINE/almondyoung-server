import { randomUUID } from 'node:crypto';
import { DbService } from '@app/db';
import { inventorySchema } from '../../../../inventory/schema/inventory.schema';
import { DemoCarrierRepository } from './demo-carrier.repository';

const DATABASE_URL = process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb('DemoCarrierRepository transitions', () => {
  let dbService: DbService<typeof inventorySchema>;
  let repository: DemoCarrierRepository;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL as string }, inventorySchema);
    repository = new DemoCarrierRepository(dbService);
  });

  afterAll(async () => {
    await dbService?.onApplicationShutdown();
  });

  it('keeps cancel terminal and makes concurrent registration idempotent', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 11);
    const canceled = await repository.allocate({
      requestKey: `integration-cancel-${suffix}`,
      requestHash: 'a'.repeat(64),
      waybillNo: `8${suffix}`,
      labelData: { demo: true },
    });
    await expect(repository.cancel(canceled.waybillNo)).resolves.toBe(true);
    await expect(repository.register(canceled.waybillNo)).resolves.toBe('canceled');

    const concurrent = await repository.allocate({
      requestKey: `integration-register-${suffix}`,
      requestHash: 'b'.repeat(64),
      waybillNo: `7${suffix}`,
      labelData: { demo: true },
    });
    await expect(
      Promise.all([repository.register(concurrent.waybillNo), repository.register(concurrent.waybillNo)]),
    ).resolves.toEqual(expect.arrayContaining(['registered', 'already_registered']));
  });
});
