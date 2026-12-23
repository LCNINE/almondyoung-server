import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { productVariants } from '../../catalog/schema/catalog.schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { UpsertMatchingDto } from '../dto/upsert-matching.dto';
import { UpdateVariantStockPolicyDto } from '../dto/variant-matching-batch.dto';
import { createModel3dProjectionStub } from './__fixtures__/model3d-projection.stub';
import { ProductSkuMappingService } from './product-sku-mapping.service';

const VARIANT_ID = '11111111-1111-4111-8111-111111111111';
const SKU_ID = '22222222-2222-4222-8222-222222222222';

type StoredPolicy = {
  variantId: string;
  preStockSellable: boolean;
  alwaysSellableZeroStock: boolean;
  availabilityOverride: 'manual_out_of_stock' | 'coming_soon' | null;
  comingSoonDate: string | null;
  restockDate: string | null;
  restockApproximate: boolean;
  discontinuing: boolean;
};

const STORED: StoredPolicy = {
  variantId: VARIANT_ID,
  preStockSellable: false,
  alwaysSellableZeroStock: true,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: '2099-01-01',
  restockApproximate: true,
  discontinuing: true,
};
const SOLD_OUT: StoredPolicy = { ...STORED, availabilityOverride: 'manual_out_of_stock' };
const COMING_SOON: StoredPolicy = { ...STORED, availabilityOverride: 'coming_soon', comingSoonDate: '2099-03-03' };

function thenable<T>(rows: T[]) {
  return {
    limit: async () => rows,
    then: (resolve: (value: T[]) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  };
}

function createStore(initial: StoredPolicy) {
  let policy: Record<string, unknown> = { ...initial };
  let matching: Record<string, unknown> | null = null;
  let links: unknown[] = [];

  const tx = {
    execute: jest.fn().mockResolvedValue([]),
    query: {
      productMatchings: { findFirst: jest.fn(async () => matching) },
      salesVariantPolicies: { findFirst: jest.fn(async () => policy) },
      productVariantSkuLinks: { findMany: jest.fn(async () => links) },
    },
    select: jest.fn(() => {
      let table: unknown;
      const query = {
        from: jest.fn((selected: unknown) => {
          table = selected;

          return query;
        }),
        leftJoin: jest.fn(() => query),
        where: jest.fn(() => {
          if (table === productVariants) {
            return thenable([{ id: VARIANT_ID }]);
          }

          if (table === wmsTables.salesVariantPolicies) {
            return thenable([policy]);
          }

          return thenable(table === wmsTables.productVariantSkuLinks ? links : []);
        }),
      };

      return query;
    }),
    update: jest.fn(() => ({
      set: (set: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            matching = { ...matching, ...set };

            return [matching];
          },
        }),
      }),
    })),
    delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
    insert: jest.fn((table: unknown) => ({
      values: (values: Record<string, unknown> | Record<string, unknown>[]) => ({
        returning: async () => {
          if (table === wmsTables.productMatchings && !Array.isArray(values)) {
            matching = { id: 'matching-1', ...values };
          }

          if (table === wmsTables.productVariantSkuLinks) {
            links = Array.isArray(values) ? values : [values];
          }

          return matching ? [matching] : [];
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (table === wmsTables.productVariantSkuLinks) {
            links = Array.isArray(values) ? values : [values];
          }

          return Promise.resolve(undefined).then(resolve);
        },
        onConflictDoUpdate: async ({ set }: { set: Record<string, unknown> }) => {
          policy = { ...policy, ...set };
        },
      }),
    })),
  };
  const service = new ProductSkuMappingService(
    { run: jest.fn((fn, txArg) => fn(txArg ?? tx)) } as never,
    {
      recalculateAndPublishForVariant: jest.fn(),
      getByVariantIds: jest.fn().mockResolvedValue([]),
    } as never,
    { wakeBacklogsWaitingForVariant: jest.fn() } as never,
    {
      resolve: jest.fn(async (input: Array<{ skuId: string; quantity: number }>) => input),
    } as never,
    createModel3dProjectionStub(),
  );

  return { service, read: () => policy };
}

const pipe = createGlobalValidationPipe();

async function savePolicy(stored: StoredPolicy, body: Record<string, unknown>) {
  const { service, read } = createStore(stored);
  const dto: UpdateVariantStockPolicyDto = await pipe.transform(body, {
    type: 'body',
    metatype: UpdateVariantStockPolicyDto,
  });

  await service.updateVariantStockPolicy(VARIANT_ID, dto);

  return read();
}

async function saveMatching(stored: StoredPolicy, body: Record<string, unknown>) {
  const { service, read } = createStore(stored);
  const dto: UpsertMatchingDto = await pipe.transform(body, { type: 'body', metatype: UpsertMatchingDto });

  await service.upsert(VARIANT_ID, dto);

  return read();
}

describe('판매 정책 저장에서 빠진 칸', () => {
  it('전역 검증 파이프는 보내지 않은 칸도 undefined 로 채운다', async () => {
    const dto = await pipe.transform({ discontinuing: true }, { type: 'body', metatype: UpdateVariantStockPolicyDto });

    expect(Object.keys(dto)).toContain('availabilityOverride');
    expect(dto.availabilityOverride).toBeUndefined();
  });

  it.each([
    ['품절로 표시', SOLD_OUT],
    ['출시 예정', COMING_SOON],
  ])('재입고일만 저장하면 %s 는 그대로 둔다', async (_name, stored) => {
    const body = { restockDate: '2099-05-05', restockApproximate: false };

    expect(await savePolicy(stored, body)).toMatchObject({ ...stored, ...body });
  });

  it.each([
    ['정책만 저장', savePolicy, { discontinuing: false }],
    ['연결 없는 매칭 저장', saveMatching, { links: [], policy: { discontinuing: false } }],
  ])('%s: 단종 예정만 보내면 나머지는 그대로 둔다', async (_name, save, body) => {
    expect(await save(COMING_SOON, body)).toMatchObject({ ...COMING_SOON, discontinuing: false });
  });

  it('null 로 보낸 칸은 지운다', async () => {
    expect(await savePolicy(COMING_SOON, { availabilityOverride: null, restockDate: null })).toMatchObject({
      ...COMING_SOON,
      availabilityOverride: null,
      comingSoonDate: null,
      restockDate: null,
    });
  });

  it('출시일만 보내면 출시 예정일 때만 바꾼다', async () => {
    const body = { comingSoonDate: '2099-04-04' };

    expect(await savePolicy(COMING_SOON, body)).toMatchObject({ ...COMING_SOON, ...body });
    expect(await savePolicy(SOLD_OUT, body)).toMatchObject(SOLD_OUT);
    expect(await savePolicy(STORED, body)).toMatchObject(STORED);
  });

  it('출시 예정을 날짜 없이 보내면 이미 출시 예정일 때만 날짜를 둔다', async () => {
    const body = { availabilityOverride: 'coming_soon' };

    expect(await savePolicy(COMING_SOON, body)).toMatchObject(COMING_SOON);
    expect(await savePolicy(SOLD_OUT, body)).toMatchObject({ ...SOLD_OUT, ...body, comingSoonDate: null });
  });

  it('출시 예정을 다른 값으로 바꾸면 출시일을 지운다', async () => {
    expect(
      await savePolicy(COMING_SOON, { availabilityOverride: 'manual_out_of_stock', comingSoonDate: '2099-04-04' }),
    ).toMatchObject({ ...SOLD_OUT, comingSoonDate: null });
  });

  it.each([
    ['판매 플래그를 하나만 보내면', { preStockSellable: true }, { preStockSellable: true }],
    ['정책을 비워 보내면', {}, { preStockSellable: true }],
  ])('재고 연결 저장: %s 빠진 플래그는 기본값, 나머지 칸은 그대로 둔다', async (_name, policy, flags) => {
    const body = { links: [{ skuId: SKU_ID, quantity: 1 }], policy };

    expect(await saveMatching(COMING_SOON, body)).toMatchObject({
      ...COMING_SOON,
      ...flags,
      alwaysSellableZeroStock: false,
    });
  });

  it('재고 연결 저장도 null 로 보낸 칸은 지운다', async () => {
    const policy = { preStockSellable: false, alwaysSellableZeroStock: true, availabilityOverride: null };

    expect(await saveMatching(COMING_SOON, { links: [{ skuId: SKU_ID, quantity: 1 }], policy })).toMatchObject({
      ...COMING_SOON,
      availabilityOverride: null,
      comingSoonDate: null,
    });
  });
});
