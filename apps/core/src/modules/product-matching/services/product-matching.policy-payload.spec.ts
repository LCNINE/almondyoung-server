import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import { FulfillmentOrderCreationBacklogService } from '../../fulfillment/backlog/fulfillment-order-creation-backlog.service';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { ResolveLegacyIgnoredMatchingDto, ResolveMatchingDto, StockPolicyDto } from '../dto/resolve-matching.dto';
import { NameMatchManager } from '../name-match/name-match.manager';
import { NameMatchReader } from '../name-match/name-match.reader';
import { createModel3dProjectionStub } from './__fixtures__/model3d-projection.stub';
import { MatchingLinkResolver } from './matching-link-resolver';
import { ProductMatchingService } from './product-matching.service';

const MATCHING_ID = '11111111-1111-4111-8111-111111111111';
const VARIANT_ID = '22222222-2222-4222-8222-222222222222';
const SKU_ID = '33333333-3333-4333-8333-333333333333';

type StoredPolicy = {
  variantId: string;
  inventoryManagement?: boolean;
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
const FLAGS = { preStockSellable: true, alwaysSellableZeroStock: false };
const STORED_FLAGS = {
  preStockSellable: STORED.preStockSellable,
  alwaysSellableZeroStock: STORED.alwaysSellableZeroStock,
};

async function createStore(initial: StoredPolicy | null, status: 'pending' | 'ignored') {
  let policy: Record<string, unknown> | null = initial && { ...initial };
  let matching: Record<string, unknown> = {
    id: MATCHING_ID,
    variantId: VARIANT_ID,
    status,
    preStockSellable: initial?.preStockSellable ?? false,
    alwaysSellableZeroStock: initial?.alwaysSellableZeroStock ?? true,
  };

  const rowsOf = (table: unknown): unknown[] => {
    if (table === wmsTables.productMatchings) {
      return [matching];
    }

    if (table === wmsTables.salesVariantPolicies) {
      return policy ? [policy] : [];
    }

    return table === wmsTables.skus ? [{ id: SKU_ID }] : [];
  };

  const tx = {
    execute: async () => [],
    select: () => ({
      from: (table: unknown) => ({
        where: () => Object.assign(Promise.resolve(rowsOf(table)), { limit: async () => rowsOf(table) }),
      }),
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: () => {
          if (table === wmsTables.productMatchings) {
            matching = { ...matching, ...set };
          }

          if (table === wmsTables.salesVariantPolicies && policy) {
            policy = { ...policy, ...set };
          }

          return { returning: async () => rowsOf(table) };
        },
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoNothing: async () => undefined,
        onConflictDoUpdate: async ({ set }: { set: Record<string, unknown> }) => {
          policy = policy ? { ...policy, ...set } : values;
        },
      }),
    }),
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      ProductMatchingService,
      NameMatchManager,
      { provide: NameMatchReader, useValue: { candidates: async () => [{ matchingId: MATCHING_ID, skuId: SKU_ID }] } },
      { provide: DbService, useValue: { db: tx, run: (fn: (trx: typeof tx) => unknown) => fn(tx) } },
      { provide: ProductSellableQuantityService, useValue: { recalculateAndPublishForVariant: jest.fn() } },
      { provide: FulfillmentOrderCreationBacklogService, useValue: { wakeBacklogsWaitingForVariant: jest.fn() } },
      { provide: AuditService, useValue: { log: jest.fn() } },
      { provide: MatchingLinkResolver, useValue: { resolve: async (links: unknown[]) => links } },
      { provide: ProductModel3dProjection, useValue: createModel3dProjectionStub() },
    ],
  }).compile();

  return {
    service: moduleRef.get(ProductMatchingService),
    nameMatch: moduleRef.get(NameMatchManager),
    readPolicy: () => policy,
    readMatching: () => matching,
  };
}

const pipe = createGlobalValidationPipe();

async function resolve(stored: StoredPolicy | null, body: Record<string, unknown>) {
  const store = await createStore(stored, 'pending');
  const dto: ResolveMatchingDto = await pipe.transform(body, { type: 'body', metatype: ResolveMatchingDto });

  await store.service.resolveMatchingPending(MATCHING_ID, dto);

  return { policy: store.readPolicy(), matching: store.readMatching() };
}

const linkSku = (stored: StoredPolicy | null, stockPolicy?: Record<string, unknown>) =>
  resolve(stored, {
    ignore: false,
    strategy: 'variant',
    links: [{ skuId: SKU_ID, quantity: 1 }],
    isGift: false,
    stockPolicy,
  });

const resolveAsVoid = (stored: StoredPolicy | null, stockPolicy?: Record<string, unknown>) =>
  resolve(stored, { ignore: false, resolveAsVoid: true, strategy: 'void', isGift: false, stockPolicy });

async function resolveLegacy(stored: StoredPolicy | null, stockPolicy?: Record<string, unknown>) {
  const store = await createStore(stored, 'ignored');
  const dto: ResolveLegacyIgnoredMatchingDto = await pipe.transform(
    { target: 'void', stockPolicy },
    { type: 'body', metatype: ResolveLegacyIgnoredMatchingDto },
  );

  await store.service.resolveLegacyIgnoredMatching(MATCHING_ID, dto);

  return { policy: store.readPolicy(), matching: store.readMatching() };
}

async function savePolicy(stored: StoredPolicy | null, body: Record<string, unknown>) {
  const store = await createStore(stored, 'pending');
  const dto: StockPolicyDto = await pipe.transform(body, { type: 'body', metatype: StockPolicyDto });

  await store.service.updateStockPolicy(MATCHING_ID, dto);

  return { policy: store.readPolicy(), matching: store.readMatching() };
}

describe.each([
  ['재고 연결', linkSku, STORED_FLAGS],
  ['재고 안 쓰는 상품', resolveAsVoid, FLAGS],
  ['옛 제외 매칭 정리', resolveLegacy, FLAGS],
  ['판매 정책', savePolicy, FLAGS],
])('%s 저장에서 빠진 칸', (_name, save, kept) => {
  it.each([
    ['품절로 표시', SOLD_OUT],
    ['출시 예정', COMING_SOON],
  ])('판매 플래그만 보내면 %s 와 날짜는 그대로 둔다', async (_mark, stored) => {
    const { policy, matching } = await save(stored, FLAGS);

    expect(policy).toMatchObject({
      availabilityOverride: stored.availabilityOverride,
      comingSoonDate: stored.comingSoonDate,
      restockDate: stored.restockDate,
      restockApproximate: stored.restockApproximate,
      discontinuing: stored.discontinuing,
    });
    expect(matching).toMatchObject(kept);
  });

  it('null 로 보낸 칸은 지운다', async () => {
    const { policy } = await save(COMING_SOON, { ...FLAGS, availabilityOverride: null, restockDate: null });

    expect(policy).toMatchObject({
      ...FLAGS,
      availabilityOverride: null,
      comingSoonDate: null,
      restockDate: null,
      restockApproximate: true,
      discontinuing: true,
    });
  });

  it('재입고일만 null 로 보내면 출시 예정은 그대로 둔다', async () => {
    const { policy } = await save(COMING_SOON, { ...FLAGS, restockDate: null });

    expect(policy).toMatchObject({ ...COMING_SOON, ...FLAGS, restockDate: null });
  });

  it('출시일만 보내면 출시 예정일 때만 바꾼다', async () => {
    const body = { ...FLAGS, comingSoonDate: '2099-04-04' };

    expect((await save(COMING_SOON, body)).policy).toMatchObject({ ...COMING_SOON, ...body });
    expect((await save(SOLD_OUT, body)).policy).toMatchObject({ ...SOLD_OUT, ...FLAGS });
  });

  it('출시 예정을 날짜 없이 보내면 이미 출시 예정일 때만 날짜를 둔다', async () => {
    const body = { ...FLAGS, availabilityOverride: 'coming_soon' };

    expect((await save(COMING_SOON, body)).policy).toMatchObject({ ...COMING_SOON, ...FLAGS });
    expect((await save(SOLD_OUT, body)).policy).toMatchObject({ ...SOLD_OUT, ...body, comingSoonDate: null });
  });
});

it('재고 안 쓰는 상품 저장에 판매 정책이 없으면 매칭만 기본값으로 돌리고 저장된 정책은 건드리지 않는다', async () => {
  const { policy, matching } = await resolveAsVoid(COMING_SOON);

  expect(policy).toEqual(COMING_SOON);
  expect(matching).toMatchObject(FLAGS);
});

describe('재고 연결만 저장하면 지금 판매 값을 그대로 둔다', () => {
  it.each([
    ['판매 정책을 보내지 않으면', undefined],
    ['주문 화면이 늘 보내던 고정 값만 보내면', FLAGS],
  ])('%s 매칭과 판매 정책이 모두 그대로다', async (_name, stockPolicy) => {
    const { policy, matching } = await linkSku(COMING_SOON, stockPolicy);

    expect(policy).toEqual(COMING_SOON);
    expect(matching).toMatchObject({ status: 'matched', strategy: 'variant', ...STORED_FLAGS });
  });

  it('판매 정책 행이 없으면 만들지 않고 매칭 값만 그대로 둔다', async () => {
    const { policy, matching } = await linkSku(null, FLAGS);

    expect(policy).toBeNull();
    expect(matching).toMatchObject({ preStockSellable: false, alwaysSellableZeroStock: true });
  });

  it('다른 판매 값을 함께 보내면 사람이 고른 것으로 보고 받은 값을 쓴다', async () => {
    const { policy, matching } = await linkSku(COMING_SOON, { ...FLAGS, discontinuing: false });

    expect(policy).toMatchObject({ ...COMING_SOON, ...FLAGS, discontinuing: false });
    expect(matching).toMatchObject(FLAGS);
  });

  it('옛 방식으로 재고 번호만 보내면서 같은 두 값을 보낸 요청은 보낸 값을 그대로 쓴다', async () => {
    const { policy, matching } = await resolve(COMING_SOON, {
      ignore: false,
      strategy: 'variant',
      skuMappings: [{ skuId: SKU_ID, quantity: 1 }],
      isGift: false,
      stockPolicy: FLAGS,
    });

    expect(matching).toMatchObject(FLAGS);
    expect(policy).toMatchObject({ ...COMING_SOON, ...FLAGS });
  });

  it('값을 하나만 보내면 그 값만 바꾸고, 보내지 않은 값은 채우지 않고 지금 값을 둔다', async () => {
    const { matching } = await linkSku(COMING_SOON, { preStockSellable: true });

    expect(matching).toMatchObject({ preStockSellable: true, alwaysSellableZeroStock: true });
  });

  it('요청을 읽을 때 보내지 않은 판매 값을 채우지 않는다', async () => {
    const dto: StockPolicyDto = await pipe.transform(
      { discontinuing: true },
      { type: 'body', metatype: StockPolicyDto },
    );

    expect(dto.preStockSellable).toBeUndefined();
    expect(dto.alwaysSellableZeroStock).toBeUndefined();
  });

  it('재고만큼만 팔기로 고른 값은 그대로 받는다', async () => {
    const flags = { preStockSellable: false, alwaysSellableZeroStock: false };
    const { matching } = await linkSku(COMING_SOON, flags);

    expect(matching).toMatchObject(flags);
  });
});

describe.each([
  ['재고 안 쓰는 상품', resolveAsVoid],
  ['옛 제외 매칭 정리', resolveLegacy],
  ['판매 정책', savePolicy],
])('%s 저장에서 판매 플래그만 보내면', (_name, save) => {
  it.each([
    ['품절로 표시', SOLD_OUT],
    ['출시 예정', COMING_SOON],
  ])('%s 인 판매 정책의 플래그만 맞춘다', async (_mark, stored) => {
    const { policy, matching } = await save({ ...stored, inventoryManagement: false }, FLAGS);

    expect(policy).toEqual({ ...stored, ...FLAGS, inventoryManagement: false, updatedAt: expect.any(Date) });
    expect(matching).toMatchObject(FLAGS);
  });

  it('판매 정책이 없으면 만들지 않는다', async () => {
    const { policy, matching } = await save(null, FLAGS);

    expect(policy).toBeNull();
    expect(matching).toMatchObject(FLAGS);
  });
});

it.each([
  ['품절로 표시', SOLD_OUT],
  ['출시 예정', COMING_SOON],
])('옛 제외 매칭 정리: 목록에서 받은 정책을 그대로 보내면 %s 와 날짜는 그대로 둔다', async (_mark, stored) => {
  const { policy, matching } = await resolveLegacy(stored, {
    preStockSellable: stored.preStockSellable,
    alwaysSellableZeroStock: stored.alwaysSellableZeroStock,
    availabilityOverride: stored.availabilityOverride,
    restockDate: stored.restockDate,
    restockApproximate: stored.restockApproximate,
    discontinuing: stored.discontinuing,
  });

  expect(policy).toMatchObject(stored);
  expect(matching).toMatchObject({
    status: 'matched',
    strategy: 'void',
    preStockSellable: stored.preStockSellable,
    alwaysSellableZeroStock: stored.alwaysSellableZeroStock,
  });
});

describe('이름으로 맞추기', () => {
  it('판매 정책이 없으면 만들지 않는다', async () => {
    const store = await createStore(null, 'pending');

    expect(await store.nameMatch.apply()).toMatchObject({ resolved: 1, failed: [] });
    expect(store.readPolicy()).toBeNull();
  });

  it('판매 정책이 있어도 판매 값은 그대로 둔다', async () => {
    const store = await createStore(COMING_SOON, 'pending');

    expect(await store.nameMatch.apply()).toMatchObject({ resolved: 1, failed: [] });
    expect(store.readPolicy()).toEqual(COMING_SOON);
    expect(store.readMatching()).toMatchObject({ status: 'matched', ...STORED_FLAGS });
  });
});
