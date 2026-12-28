jest.mock('./product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../../../inventory/product-sellable-quantity/services/product-variant-lock', () => ({
  lockProductVariants: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../addons/product-addon.manager', () => ({
  ...jest.requireActual<typeof import('../../addons/product-addon.manager')>('../../addons/product-addon.manager'),
  lockProductAddonLinks: jest.fn().mockResolvedValue(undefined),
}));

jest.mock(
  '@packages/event-contracts',
  () => ({
    PRODUCT_STREAM: { topic: { topic: 'products.events.v1' }, aggregateType: 'Product' },
  }),
  { virtual: true },
);
jest.mock('./product-audit-log', () => ({
  ...jest.requireActual('./product-audit-log'),
  recordProductAudit: jest.fn().mockResolvedValue(undefined),
}));

import { NotFoundException } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { DraftOwnerChangedError, ProductVersionsService } from './product-versions.service';
import { QuantityDiscountManager } from '../../pricing/quantity-discount.manager';
import { recordProductAudit } from './product-audit-log';
import { lockProductMasters } from './product-master-lock';
import { lockProductVariants } from '../../../../inventory/product-sellable-quantity/services/product-variant-lock';
import { ProductSkuMappingService } from '../../../../product-matching/services/product-sku-mapping.service';
import { lockProductAddonLinks } from '../../addons/product-addon.manager';
import {
  planChannelListingReconciliation,
  type VariantOptionCombo,
  type ReconcilableListing,
  type ChannelListingReconciliationPlan,
} from './channel-listing-reconciliation';
import type { DbTransaction } from '../../../catalog.types';
import {
  productMasterOptionGroups,
  productMasterPricingRules,
  productMasterPurchaseConstraints,
  productMasterVariants,
  productMasterVersions,
  productOptionGroupDisplays,
  productOptionValueDisplays,
  productPurchaseConstraints,
  productTagValues,
} from '../../../schema/catalog.schema';

describe('ProductVersionsService Medusa projection outbox events', () => {
  function makeService(ambientTx?: object) {
    const productPublisher = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const projectionSnapshotAssembler = {
      assembleActiveVersionSnapshot: jest.fn(),
    };
    const pricingValidator = {
      assertPublishablePrices: jest.fn().mockResolvedValue(undefined),
      validateCalculatedPrices: jest.fn().mockResolvedValue(undefined),
    };
    const priceCacheService = {
      cachePricesForVersion: jest.fn().mockResolvedValue(undefined),
      getCachedPriceSetsByVersion: jest.fn().mockResolvedValue([]),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariants: jest.fn().mockResolvedValue(undefined),
    };
    const purchaseConstraints = {
      getForVersion: jest.fn().mockResolvedValue(null),
      upsertForVersion: jest.fn().mockResolvedValue(null),
    };
    const productAddons = {
      assertValid: jest.fn().mockResolvedValue(undefined),
      remapLinkedVariants: jest.fn().mockResolvedValue([]),
    };

    const skuMappingService: ProductSkuMappingService = Object.create(ProductSkuMappingService.prototype);
    const skuMapping = {
      service: skuMappingService,
      lockHeldStockSkus: jest.spyOn(skuMappingService, 'lockHeldStockSkus').mockResolvedValue(undefined),
      applyHeldStock: jest.spyOn(skuMappingService, 'applyHeldStock').mockResolvedValue(undefined),
    };

    const quantityDiscounts: QuantityDiscountManager = Object.create(QuantityDiscountManager.prototype);
    jest.spyOn(quantityDiscounts, 'copyMapping').mockResolvedValue(undefined);
    jest.spyOn(quantityDiscounts, 'deleteForVersion').mockResolvedValue(undefined);
    jest.spyOn(quantityDiscounts, 'assertCompatibleWithPrices').mockResolvedValue(undefined);

    const service = new ProductVersionsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(ambientTx)) } as any,
      productPublisher as any,
      pricingValidator as any,
      {} as any,
      projectionSnapshotAssembler as any,
      priceCacheService as any,
      {} as any,
      productSellableQuantity as any,
      purchaseConstraints as any,
      quantityDiscounts,
      productAddons as any,
      skuMappingService,
    );
    jest.spyOn(service, 'compareVersions').mockResolvedValue([]);
    jest.spyOn(service, 'getVersionVariants').mockResolvedValue([]);
    Reflect.set(service, '_versionVariantIds', jest.fn().mockResolvedValue([]));

    return {
      service,
      productPublisher,
      projectionSnapshotAssembler,
      pricingValidator,
      priceCacheService,
      productSellableQuantity,
      purchaseConstraints,
      productAddons,
      quantityDiscounts,
      skuMapping,
    };
  }

  describe('발행과 함께 적용하는 재고 연결과 판매 방식', () => {
    const HELD = '11111111-1111-4111-8111-111111111111';
    const heldStock = [
      {
        variantId: HELD,
        policy: { availabilityOverride: 'manual_out_of_stock' as const },
        expected: { policy: { availabilityOverride: null } },
      },
    ];

    function prepare() {
      const made = makeService();
      const { service, skuMapping, productSellableQuantity, productPublisher, projectionSnapshotAssembler } = made;
      const order: string[] = [];
      const deletion: { deletedAt: Date | null } = { deletedAt: null };
      const tx = {
        select: jest.fn(() => ({ from: () => ({ where: async () => [deletion] }) })),
        execute: jest.fn().mockResolvedValue([{ next: 10001 }]),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      };
      const step = (name: string) => jest.fn(async () => void order.push(name));

      jest.mocked(lockProductAddonLinks).mockImplementation(step('lockAddonLinks'));
      jest.mocked(lockProductMasters).mockImplementation(step('lockMaster'));
      jest.mocked(lockProductVariants).mockImplementation(step('lockOptions'));
      Reflect.set(service, '_validateVariantCodeUniqueness', step('firstCheck'));
      skuMapping.lockHeldStockSkus.mockImplementation(step('lockHeldSkus'));
      skuMapping.applyHeldStock.mockImplementation(step('applyHeldStock'));
      jest
        .spyOn(service, 'getVersionById')
        .mockResolvedValue(Object.assign(Object.create(null), { id: 'draft', masterId: 'master', status: 'draft' }));
      jest.spyOn(service, 'getActiveVersion').mockRejectedValue(new Error('none'));
      jest.spyOn(service, 'validateProductCodeUniqueness').mockResolvedValue(undefined);
      const optionsOf = jest.fn(async (versionId: string) => (versionId === 'live' ? ['old', HELD] : [HELD, 'new']));
      Reflect.set(service, '_versionVariantIds', optionsOf);
      Reflect.set(service, '_reconcileMatchingsAfterPublish', step('reconcileMatchings'));
      Reflect.set(service, '_reconcileAssetLinksAfterPublish', jest.fn());
      Reflect.set(service, '_reconcileChannelListingsAfterPublish', jest.fn());
      Reflect.set(service, '_validateDigitalAssetLinks', jest.fn());
      Reflect.set(service, '_publishVariantChangeEvents', jest.fn());
      Reflect.set(service, '_remapAddonLinksAfterPublish', jest.fn());
      projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockImplementation(async () => {
        order.push('assembleSnapshot');

        return { snapshot: { name: 'A' }, categoryIds: [], primaryCategoryId: null };
      });
      productSellableQuantity.recalculateAndPublishForVariants.mockImplementation(step('recalculate'));

      const publish = (options?: Parameters<typeof service.publishVersion>[3]) =>
        service.publishVersion('draft', 'user', Object.assign(Object.create(null), tx), options);

      return { ...made, order, publish, productPublisher, tx, deletion };
    }

    afterEach(() => {
      jest.mocked(lockProductAddonLinks).mockReset().mockResolvedValue(undefined);
      jest.mocked(lockProductMasters).mockReset().mockResolvedValue(undefined);
      jest.mocked(lockProductVariants).mockReset().mockResolvedValue(undefined);
    });

    it('잠그는 옵션과 다시 계산하는 옵션을 같은 조회로 정하고, 첫 쓰기 전에 한 번만 잠근다', async () => {
      const { service, publish, order, productSellableQuantity } = prepare();
      jest
        .spyOn(service, 'getActiveVersion')
        .mockResolvedValue(Object.assign(Object.create(null), { id: 'live', masterId: 'master', status: 'active' }));

      await publish({ heldStock });

      const locked = jest.mocked(lockProductVariants).mock.calls[0][1];

      expect(locked).toEqual([HELD, 'new', 'old', HELD]);
      expect(productSellableQuantity.recalculateAndPublishForVariants.mock.calls[0][0]).toBe(locked);
      expect(order.slice(0, 5)).toEqual(['lockAddonLinks', 'lockHeldSkus', 'lockMaster', 'lockOptions', 'firstCheck']);
      expect(order.filter((name) => name === 'lockOptions')).toHaveLength(1);
    });

    it('함께 보낸 옵션이 이 버전에 없으면 옵션을 잠그기 전에 거절한다', async () => {
      const { publish, skuMapping } = prepare();
      const stray = [{ ...heldStock[0], variantId: '99999999-9999-4999-8999-999999999999' }];

      await expect(publish({ heldStock: stray })).rejects.toThrow('발행할 버전에 없는 옵션입니다');

      expect(lockProductVariants).not.toHaveBeenCalled();
      expect(skuMapping.applyHeldStock).not.toHaveBeenCalled();
    });

    it('재고, 상품 순서로 잠그고 가용 수량 계산과 최종 이벤트보다 먼저 적용한다', async () => {
      const { publish, order, skuMapping } = prepare();

      await publish({ heldStock });

      expect(order).toEqual([
        'lockAddonLinks',
        'lockHeldSkus',
        'lockMaster',
        'lockOptions',
        'firstCheck',
        'reconcileMatchings',
        'applyHeldStock',
        'assembleSnapshot',
        'recalculate',
      ]);
      expect(skuMapping.applyHeldStock).toHaveBeenCalledWith('master', heldStock, expect.anything());
    });

    it('적용이 거절되면 최종 이벤트도 가용 수량 계산도 하지 않는다', async () => {
      const { publish, skuMapping, productPublisher, productSellableQuantity } = prepare();
      skuMapping.applyHeldStock.mockRejectedValue(new Error('held stock changed'));

      await expect(publish({ heldStock })).rejects.toThrow('held stock changed');

      expect(productPublisher.enqueue).not.toHaveBeenCalled();
      expect(productSellableQuantity.recalculateAndPublishForVariants).not.toHaveBeenCalled();
    });

    it('값이 없으면 지금처럼 발행하고 재고 쪽은 건드리지 않는다', async () => {
      const { publish, order, skuMapping } = prepare();

      await publish();

      expect(order).toEqual([
        'lockAddonLinks',
        'lockMaster',
        'lockOptions',
        'firstCheck',
        'reconcileMatchings',
        'assembleSnapshot',
        'recalculate',
      ]);
      expect(skuMapping.lockHeldStockSkus).not.toHaveBeenCalled();
      expect(skuMapping.applyHeldStock).not.toHaveBeenCalled();
    });

    it('발행은 재고가 움직인 일이 아니므로 그런 표시 없이 다시 계산한다', async () => {
      const { publish, productSellableQuantity } = prepare();

      await publish();

      expect(productSellableQuantity.recalculateAndPublishForVariants.mock.calls[0]).toHaveLength(2);
    });

    it.each([
      ['출시 예정 없이 출시일만 보내면', { availabilityOverride: null, comingSoonDate: '2027-01-10' }],
      ['바꿀 값이 없으면', {}],
    ])('%s 아무것도 잠그거나 쓰기 전에 거절한다', async (_name, policy) => {
      const { publish, order, tx } = prepare();
      const expected = { policy: { availabilityOverride: null, comingSoonDate: null } };

      await expect(publish({ heldStock: [{ variantId: HELD, policy, expected }] })).rejects.toBeInstanceOf(
        BadRequestError,
      );

      expect(order).toEqual([]);
      expect(tx.update).not.toHaveBeenCalled();
    });

    const versionOf = (values: Record<string, unknown>) =>
      Object.assign(Object.create(null), { id: 'draft', masterId: 'master', ...values });
    const codeOf = (result: Promise<unknown>) =>
      result.then(
        () => 'published',
        (error: { getErrorCode(): string }) => error.getErrorCode(),
      );

    it.each([[heldStock], [[]]])(
      '반영된 뒤 내려간 버전에 같은 요청이 다시 오면 되돌리지 않고 거절한다',
      async (held) => {
        const { service, publish, order, tx, productPublisher } = prepare();
        jest.spyOn(service, 'getVersionById').mockResolvedValue(versionOf({ status: 'inactive' }));

        await expect(codeOf(publish({ heldStock: held, expectedActiveVersionId: 'live' }))).resolves.toBe(
          'VERSION_REPLACED',
        );

        expect(order).toEqual(['lockAddonLinks', 'lockMaster']);
        expect(tx.update).not.toHaveBeenCalled();
        expect(productPublisher.enqueue).not.toHaveBeenCalled();
      },
    );

    it('재고 연결 칸을 보내지 않는 되돌리기는 지금처럼 내려간 버전을 반영한다', async () => {
      const { service, publish, productPublisher } = prepare();
      jest.spyOn(service, 'getVersionById').mockResolvedValue(versionOf({ status: 'inactive' }));

      await publish();

      expect(productPublisher.enqueue).toHaveBeenCalledTimes(1);
    });

    it('첫 읽기에는 드래프트였어도 상품 잠금 뒤에 다시 읽은 상태로 정한다', async () => {
      const { service, publish, order, tx } = prepare();
      jest
        .spyOn(service, 'getVersionById')
        .mockResolvedValueOnce(versionOf({ status: 'draft' }))
        .mockResolvedValue(versionOf({ status: 'inactive' }));

      await expect(codeOf(publish({ heldStock }))).resolves.toBe('VERSION_REPLACED');

      expect(order).toEqual(['lockAddonLinks', 'lockHeldSkus', 'lockMaster']);
      expect(tx.update).not.toHaveBeenCalled();
    });

    it.each(['draft', 'active', 'inactive'])(
      '지워진 상품이나 버전이면 상태가 %s 여도 성공으로 답하지 않는다',
      async (status) => {
        const { service, publish, deletion, tx } = prepare();
        const read = jest.spyOn(service, 'getVersionById');

        read.mockResolvedValue(versionOf({ status, deletedAt: new Date() }));
        await expect(codeOf(publish({ heldStock: [] }))).resolves.toBe('VERSION_DELETED');

        read.mockResolvedValue(versionOf({ status, deletedAt: null }));
        deletion.deletedAt = new Date();
        await expect(codeOf(publish({ heldStock: [] }))).resolves.toBe('VERSION_DELETED');

        expect(tx.update).not.toHaveBeenCalled();
      },
    );

    it('버전이 아예 없어졌으면 같은 이름으로 거절하고, 재고 연결 칸이 없는 요청에는 지금처럼 답한다', async () => {
      const { service, publish } = prepare();
      jest.spyOn(service, 'getVersionById').mockRejectedValue(new NotFoundException('Version draft not found'));

      await expect(codeOf(publish({ heldStock }))).resolves.toBe('VERSION_DELETED');
      await expect(publish()).rejects.toBeInstanceOf(NotFoundException);
    });

    describe('이미 판매 중인 버전에 같은 요청이 다시 오면', () => {
      function prepareActive(missing: string[]) {
        const prepared = prepare();
        const { service, skuMapping } = prepared;

        jest.spyOn(service, 'getVersionById').mockResolvedValue(versionOf({ status: 'active' }));
        const findUnapplied = jest.spyOn(skuMapping.service, 'findUnappliedHeldStock').mockResolvedValue(missing);

        return { ...prepared, findUnapplied };
      }

      it('함께 보낸 값이 모두 들어가 있으면 아무것도 쓰지 않고 성공으로 답한다', async () => {
        const { publish, order, findUnapplied, productPublisher, productSellableQuantity } = prepareActive([]);

        await expect(publish({ heldStock, expectedActiveVersionId: 'live' })).resolves.toBeUndefined();

        expect(order).toEqual(['lockAddonLinks', 'lockMaster', 'lockOptions']);
        expect(findUnapplied).toHaveBeenCalledWith(heldStock, expect.anything());
        expect(productPublisher.enqueue).not.toHaveBeenCalled();
        expect(productSellableQuantity.recalculateAndPublishForVariants).not.toHaveBeenCalled();
      });

      it('함께 보낸 값이 비어 있어도 성공으로 답한다', async () => {
        const { publish, findUnapplied } = prepareActive([]);

        await expect(publish({ heldStock: [] })).resolves.toBeUndefined();
        expect(findUnapplied).not.toHaveBeenCalled();
      });

      it('들어가지 않은 옵션이 있으면 그 옵션을 담아 409 로 답한다', async () => {
        const { publish } = prepareActive([HELD]);
        const result = publish({ heldStock });

        await expect(result).rejects.toMatchObject({ variantIds: [HELD] });
        await expect(result.catch((error: { getErrorCode(): string }) => error.getErrorCode())).resolves.toBe(
          'HELD_STOCK_NOT_APPLIED',
        );
      });

      it('보낸 재고가 그사이 지워졌어도 재고를 찾지 못했다고 하지 않고 들어가지 않은 옵션을 알려 준다', async () => {
        const { publish, skuMapping } = prepareActive([HELD]);
        skuMapping.lockHeldStockSkus.mockRejectedValue(new Error('SKU not found'));

        await expect(codeOf(publish({ heldStock }))).resolves.toBe('HELD_STOCK_NOT_APPLIED');
      });

      it('이 버전에 없는 옵션을 보냈으면 거절한다', async () => {
        const { publish } = prepareActive([]);
        const stray = [{ ...heldStock[0], variantId: '99999999-9999-4999-8999-999999999999' }];

        await expect(publish({ heldStock: stray })).rejects.toThrow('발행할 버전에 없는 옵션입니다');
      });

      it('재고 연결 칸을 보내지 않는 예전 화면은 지금처럼 거절한다', async () => {
        const { publish, findUnapplied } = prepareActive([]);

        await expect(publish({ expectedActiveVersionId: 'live' })).rejects.toThrow(
          'Only draft or inactive versions can be published',
        );
        await expect(publish()).rejects.toThrow('Only draft or inactive versions can be published');
        expect(findUnapplied).not.toHaveBeenCalled();
      });
    });
  });

  describe('판매 중인 버전이 없어야 한다는 조건', () => {
    function prepare(activeRows: { id: string }[]) {
      const { service } = makeService();
      const lock = jest.fn().mockResolvedValue(activeRows);
      const tx = { select: jest.fn(() => ({ from: () => ({ where: () => ({ for: lock }) }) })), update: jest.fn() };

      jest
        .spyOn(service, 'getVersionById')
        .mockResolvedValue(
          Object.assign(Object.create(null), { id: 'draft', masterId: 'master', status: 'draft', productCode: 'AY-1' }),
        );
      jest.spyOn(service, 'getActiveVersion').mockRejectedValue(new Error('stop after the check'));
      Reflect.set(
        service,
        '_validateVariantCodeUniqueness',
        jest.fn().mockRejectedValue(new Error('passed the check')),
      );

      const publish = (options?: Parameters<typeof service.publishVersion>[3]) =>
        service.publishVersion('draft', 'user', Object.assign(Object.create(null), tx), options);

      return { publish, tx, lock };
    }

    it('null 을 보냈는데 그사이 판매 중인 버전이 생겼으면 409 로 거절한다', async () => {
      const { publish, tx } = prepare([{ id: 'published-meanwhile' }]);

      const result = publish({ expectedActiveVersionId: null });

      await expect(result).rejects.toThrow('활성 버전이 변경');
      await expect(result.catch((error: { getErrorCode(): string }) => error.getErrorCode())).resolves.toBe(
        'ACTIVE_VERSION_CHANGED',
      );
      expect(tx.update).not.toHaveBeenCalled();
    });

    it('null 을 보냈고 판매 중인 버전이 없으면 통과한다', async () => {
      const { publish, lock } = prepare([]);

      await expect(publish({ expectedActiveVersionId: null })).rejects.toThrow('passed the check');
      expect(lock).toHaveBeenCalledWith('update');
    });

    it('값을 보내지 않으면 검사하지 않는다', async () => {
      const { publish, tx } = prepare([{ id: 'published-meanwhile' }]);

      await expect(publish({ expectedActiveVersionId: undefined })).rejects.toThrow('passed the check');
      expect(tx.select).not.toHaveBeenCalled();
    });
  });

  describe('화면에서 본 작성자', () => {
    function prepare(version: Record<string, unknown>) {
      const { service } = makeService();
      const order: string[] = [];
      const tx = { update: jest.fn() };

      jest.mocked(lockProductMasters).mockImplementationOnce(async () => void order.push('lockMaster'));
      jest.spyOn(service, 'getVersionById').mockImplementation(async () => {
        order.push('read');

        return Object.assign(Object.create(null), {
          id: 'draft',
          masterId: 'master',
          status: 'draft',
          productCode: 'AY-1',
          ...version,
        });
      });
      jest.spyOn(service, 'getActiveVersion').mockRejectedValue(new Error('no active version'));
      Reflect.set(
        service,
        '_validateVariantCodeUniqueness',
        jest.fn().mockRejectedValue(new Error('passed the check')),
      );

      const publish = (options?: Parameters<typeof service.publishVersion>[3]) =>
        service.publishVersion('draft', 'user', Object.assign(Object.create(null), tx), options);

      return { publish, tx, order };
    }

    it.each([
      ['다른 직원이 이어받았으면', 'me', 'other'],
      ['작성자가 없던 상품에 작성자가 생겼으면', null, 'other'],
      ['작성자가 없어졌으면', 'me', null],
    ])('%s 상품 잠금 뒤에 읽은 작성자와 견줘 409 로 거절한다', async (_name, expectedOwnerId, draftOwnerId) => {
      const { publish, tx, order } = prepare({ draftOwnerId });
      const code = publish({ expectedOwnerId }).catch((error: { getErrorCode(): string }) => error.getErrorCode());

      await expect(code).resolves.toBe('DRAFT_OWNER_CHANGED');
      expect(order).toEqual(['read', 'lockMaster', 'read']);
      expect(tx.update).not.toHaveBeenCalled();
    });

    it.each([
      ['본 작성자가 그대로면', { draftOwnerId: 'me' }, { expectedOwnerId: 'me' }],
      ['작성자가 여전히 없으면', { draftOwnerId: null }, { expectedOwnerId: null }],
      ['작성자를 보내지 않는 예전 화면이면', { draftOwnerId: 'other' }, {}],
      ['내려간 버전을 되돌릴 때는', { draftOwnerId: null, status: 'inactive' }, { expectedOwnerId: 'me' }],
    ])('%s 통과한다', async (_name, version, options) => {
      const { publish } = prepare(version);

      await expect(publish(options)).rejects.toThrow('passed the check');
    });
  });

  describe('다른 직원이 작성하던 상품 이어받기', () => {
    function prepare(version: Record<string, unknown>) {
      const { service } = makeService();
      const order: string[] = [];
      const written: unknown[] = [];
      const tx = {
        update: jest.fn(() => ({
          set: (values: unknown) => {
            written.push(values);

            return { where: jest.fn().mockResolvedValue(undefined) };
          },
        })),
      };

      jest.mocked(lockProductMasters).mockImplementationOnce(async () => void order.push('lockMaster'));
      jest.spyOn(service, 'getVersionById').mockImplementation(async () => {
        order.push('read');

        return Object.assign(Object.create(null), { id: 'draft', masterId: 'master', status: 'draft', ...version });
      });

      const takeOver = (expectedOwnerId: string | null, userId = 'me') =>
        service.takeOverDraft('master', 'draft', userId, expectedOwnerId, Object.assign(Object.create(null), tx));

      return { takeOver, order, written };
    }

    it('상품 잠금을 잡은 뒤 읽고, 작성자만 나로 바꾼다', async () => {
      const { takeOver, order, written } = prepare({ draftOwnerId: 'owner' });

      await expect(takeOver('owner')).resolves.toEqual({ id: 'draft', draftOwnerId: 'me' });

      expect(order).toEqual(['lockMaster', 'read']);
      expect(written).toEqual([{ draftOwnerId: 'me' }]);
    });

    it('작성자가 없던 드래프트는 null 을 보내 이어받는다', async () => {
      const { takeOver, written } = prepare({ draftOwnerId: null });

      await takeOver(null);

      expect(written).toEqual([{ draftOwnerId: 'me' }]);
    });

    it('화면에서 본 작성자가 그사이 바뀌었으면 409 로 거절하고 바꾸지 않는다', async () => {
      const { takeOver, written } = prepare({ draftOwnerId: 'third' });

      await expect(takeOver('owner')).rejects.toThrow('그사이 다른 직원이 이어받았습니다');
      await expect(takeOver(null)).rejects.toBeInstanceOf(DraftOwnerChangedError);
      expect(written).toEqual([]);
    });

    it('이미 내 것이면 본 작성자가 달라도 아무것도 바꾸지 않고 성공한다', async () => {
      const { takeOver, written } = prepare({ draftOwnerId: 'me' });

      await expect(takeOver('owner')).resolves.toEqual({ id: 'draft', draftOwnerId: 'me' });
      expect(written).toEqual([]);
    });

    it.each([
      ['판매 중이거나 지난 버전', { status: 'active', draftOwnerId: null }, '작성 중인 상품만 이어받을 수 있습니다'],
      ['다른 상품의 버전', { masterId: 'another', draftOwnerId: 'owner' }, '이 상품의 버전이 아닙니다'],
      [
        '일괄 등록 세션의 드래프트',
        { bulkSessionId: 'session', draftOwnerId: 'owner' },
        '일괄 등록 세션이 관리하는 상품은 이어받을 수 없습니다',
      ],
    ])('%s 은 이어받지 못한다', async (_name, version, message) => {
      const { takeOver, written } = prepare(version);

      await expect(takeOver('owner')).rejects.toThrow(message);
      expect(written).toEqual([]);
    });
  });

  it('드래프트 삭제는 상품 잠금을 잡은 뒤 상태를 다시 읽는다', async () => {
    const { service } = makeService();
    const read = jest
      .spyOn(service, 'getVersionById')
      .mockResolvedValueOnce(Object.assign(Object.create(null), { id: 'draft', masterId: 'master', status: 'draft' }))
      .mockResolvedValueOnce(Object.assign(Object.create(null), { id: 'draft', masterId: 'master', status: 'active' }));
    const tx = { select: jest.fn(), delete: jest.fn() };

    await expect(service.deleteDraftVersion('draft', Object.assign(Object.create(null), tx))).rejects.toThrow(
      'Only draft versions can be deleted',
    );

    expect(lockProductMasters).toHaveBeenCalledWith(expect.anything(), ['master']);
    expect(read).toHaveBeenCalledTimes(2);
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('rechecks the target version after the shared master lock before lifecycle writes', async () => {
    const { service } = makeService();
    const version = { id: 'version', masterId: 'master', status: 'draft' };
    const read = jest
      .spyOn(service, 'getVersionById')
      .mockResolvedValueOnce(version as any)
      .mockResolvedValueOnce({ ...version, status: 'active' } as any);
    const tx = { update: jest.fn() } as any;

    await expect(service.publishVersion('version', 'user', tx)).rejects.toThrow('Only draft or inactive');

    expect(lockProductMasters).toHaveBeenCalledWith(tx, ['master']);
    expect(read).toHaveBeenCalledTimes(2);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('enqueues ProductMasterActiveVersionChanged through the transactional outbox using the provided tx', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    const tx = {} as any;
    const snapshot = {
      masterId: 'master-1',
      versionId: 'version-2',
      version: 2,
      name: 'Lip Tint',
      variants: [],
      status: 'active',
      isWholesaleOnly: false,
      hideMembershipPriceForNonMembers: false,
      isVisibleToMembersOnly: false,
      isMembershipOnly: false,
      isGiftcard: false,
      discountable: true,
      categories: [{ id: 'cat-1' }],
      purchaseConstraint: {
        requiresMembership: true,
        lifetimeQuantityLimit: 3,
      },
    };

    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot,
      categoryIds: ['cat-1'],
      primaryCategoryId: 'cat-1',
    });

    await (service as any)._emitActiveVersionChangedEvent(
      {
        id: 'version-2',
        masterId: 'master-1',
        name: 'Lip Tint',
      },
      null,
      'published',
      tx,
    );

    expect(projectionSnapshotAssembler.assembleActiveVersionSnapshot).toHaveBeenCalledWith('master-1', 'version-2', tx);
    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ProductMasterActiveVersionChanged',
        aggregateId: 'master-1',
        payload: expect.objectContaining({
          masterId: 'master-1',
          versionId: 'version-2',
          name: 'Lip Tint',
          previousActiveVersionId: null,
          categoryIds: ['cat-1'],
          primaryCategoryId: 'cat-1',
          changeReason: 'published',
          snapshot: expect.objectContaining({
            purchaseConstraint: {
              requiresMembership: true,
              lifetimeQuantityLimit: 3,
            },
          }),
        }),
      }),
      tx,
    );
    expect(productPublisher.publishEvent).not.toHaveBeenCalled();
  });

  it('임포트 게시면 payload 에 origin 과 importSessionId 를 싣는다', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot: null,
      categoryIds: [],
      primaryCategoryId: null,
    });

    await (service as any)._emitActiveVersionChangedEvent(
      { id: 'version-2', masterId: 'master-1', name: 'Lip Tint' },
      null,
      'published',
      {} as any,
      { origin: 'bulk_import', importSessionId: 'session-1' },
    );

    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          origin: 'bulk_import',
          importSessionId: 'session-1',
        }),
      }),
      expect.anything(),
    );
  });

  it('단건 게시면 origin 키 자체가 payload 에 없다', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot: null,
      categoryIds: [],
      primaryCategoryId: null,
    });

    await (service as any)._emitActiveVersionChangedEvent(
      { id: 'version-2', masterId: 'master-1', name: 'Lip Tint' },
      null,
      'published',
      {} as any,
    );

    // `origin: undefined` 로도 통과하지 않도록 키 존재 자체를 본다 —
    // 단건 경로의 payload 는 이 스테이지 전후로 바이트 단위로 같아야 한다.
    const [{ payload }] = productPublisher.enqueue.mock.calls[0];
    expect(Object.prototype.hasOwnProperty.call(payload, 'origin')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(payload, 'importSessionId')).toBe(false);
  });

  it('uses the caller-provided active changeReason instead of inferring rollback from previous active version', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    const tx = {} as any;
    const snapshot = {
      masterId: 'master-1',
      versionId: 'version-2',
      version: 2,
      name: 'Snapshot Name',
      variants: [],
      status: 'active',
      isWholesaleOnly: false,
      hideMembershipPriceForNonMembers: false,
      isVisibleToMembersOnly: false,
      isMembershipOnly: false,
      isGiftcard: false,
      discountable: true,
      categories: [],
    };
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot,
      categoryIds: [],
      primaryCategoryId: null,
    });

    await (service as any)._emitActiveVersionChangedEvent(
      {
        id: 'version-2',
        masterId: 'master-1',
        name: 'Version Name',
      },
      {
        id: 'version-1',
        masterId: 'master-1',
      },
      'published',
      tx,
    );

    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          versionId: 'version-2',
          name: 'Snapshot Name',
          previousActiveVersionId: 'version-1',
          changeReason: 'published',
          snapshot,
        }),
      }),
      tx,
    );
  });

  it('fails published/rollback events before enqueueing when the projection snapshot cannot be assembled', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    const tx = {} as any;
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockRejectedValue(new Error('snapshot unavailable'));

    await expect(
      (service as any)._emitActiveVersionChangedEvent(
        {
          id: 'version-2',
          masterId: 'master-1',
          name: 'Lip Tint',
        },
        null,
        'published',
        tx,
      ),
    ).rejects.toThrow('snapshot unavailable');

    expect(productPublisher.enqueue).not.toHaveBeenCalled();
  });

  it('enqueues unpublished events without a snapshot, active version id, or category projection', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    const tx = {} as any;

    await (service as any)._emitActiveVersionChangedEvent(
      {
        id: 'version-2',
        masterId: 'master-1',
        name: 'Lip Tint',
      },
      {
        id: 'version-2',
        masterId: 'master-1',
      },
      'unpublished',
      tx,
    );

    expect(projectionSnapshotAssembler.assembleActiveVersionSnapshot).not.toHaveBeenCalled();
    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          masterId: 'master-1',
          versionId: null,
          name: null,
          previousActiveVersionId: 'version-2',
          categoryIds: [],
          primaryCategoryId: null,
          changeReason: 'unpublished',
          snapshot: null,
        }),
      }),
      tx,
    );
  });

  it('publishes a draft with validation, price cache, active transition, snapshot enqueue, and sellable recalculation in order', async () => {
    const {
      service,
      productPublisher,
      projectionSnapshotAssembler,
      pricingValidator,
      priceCacheService,
      productSellableQuantity,
      quantityDiscounts,
    } = makeService();
    const order: string[] = [];
    const tx = {
      execute: jest.fn().mockResolvedValue([{ next: 10001 }]),
      update: jest.fn(() => ({
        set: jest.fn((values: { status?: string }) => ({
          where: jest.fn(async () => {
            if (values.status === 'inactive') {
              order.push('deactivatePrevious');
            }
            if (values.status === 'active') {
              order.push('activateTarget');
            }
          }),
        })),
      })),
    };

    (service as any).getVersionById = jest.fn().mockResolvedValue({
      id: 'version-2',
      masterId: 'master-1',
      status: 'draft',
      name: 'Lip Tint',
      fulfillmentKind: 'physical',
    });
    (service as any).getActiveVersion = jest.fn().mockResolvedValue({
      id: 'version-1',
      masterId: 'master-1',
      status: 'active',
    });
    (service as any)._validateVariantCodeUniqueness = jest.fn(async () => order.push('validateVariantCode'));
    service.validateProductCodeUniqueness = jest.fn(async () => order.push('validateProductCode')) as any;
    pricingValidator.assertPublishablePrices.mockImplementation(async () => order.push('requirePrices'));
    pricingValidator.validateCalculatedPrices.mockImplementation(async () => order.push('validatePrices'));
    priceCacheService.cachePricesForVersion.mockImplementation(async () => order.push('cachePrices'));
    (service as any)._reconcileMatchingsAfterPublish = jest.fn(async () => order.push('reconcileMatchings'));
    (service as any)._reconcileAssetLinksAfterPublish = jest.fn(async () => order.push('reconcileAssetLinks'));
    (service as any)._reconcileChannelListingsAfterPublish = jest.fn(async () =>
      order.push('reconcileChannelListings'),
    );
    (service as any)._publishVariantChangeEvents = jest.fn(async () => order.push('publishVariantChanges'));
    (service as any)._remapAddonLinksAfterPublish = jest.fn(async () => order.push('remapAddonLinks'));
    (service as any).getVersionVariants = jest.fn().mockResolvedValue([]);
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockImplementation(async () => {
      order.push('assembleSnapshot');
      return {
        snapshot: {
          masterId: 'master-1',
          versionId: 'version-2',
          version: 2,
          name: 'Lip Tint',
          variants: [],
          status: 'active',
          isWholesaleOnly: false,
          hideMembershipPriceForNonMembers: false,
          isVisibleToMembersOnly: false,
          isMembershipOnly: false,
          isGiftcard: false,
          discountable: true,
          categories: [],
        },
        categoryIds: [],
        primaryCategoryId: null,
      };
    });
    productPublisher.enqueue.mockImplementation(async () => order.push('saveOutbox'));
    productSellableQuantity.recalculateAndPublishForVariants.mockImplementation(async () =>
      order.push('recalculateSellableQuantity'),
    );

    await service.publishVersion('version-2', 'user-1', tx as any);

    expect(quantityDiscounts.assertCompatibleWithPrices).toHaveBeenCalledWith('master-1', 'version-2', tx);
    expect(order).toEqual([
      'validateVariantCode',
      'validateProductCode',
      'requirePrices',
      'validatePrices',
      'cachePrices',
      'deactivatePrevious',
      'activateTarget',
      'reconcileMatchings',
      'reconcileAssetLinks',
      'reconcileChannelListings',
      'publishVariantChanges',
      'assembleSnapshot',
      'saveOutbox',
      'remapAddonLinks',
      'recalculateSellableQuantity',
    ]);
    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          changeReason: 'published',
          previousActiveVersionId: 'version-1',
        }),
      }),
      tx,
    );
  });

  it('determines publish changeReason from the target version pre-publish status', async () => {
    const { service } = makeService();
    const tx = {
      execute: jest.fn().mockResolvedValue([{ next: 10001 }]),
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn().mockResolvedValue(undefined),
        })),
      })),
    };
    const emit = jest.fn().mockResolvedValue(undefined);

    (service as any)._emitActiveVersionChangedEvent = emit;
    (service as any)._validateVariantCodeUniqueness = jest.fn().mockResolvedValue(undefined);
    service.validateProductCodeUniqueness = jest.fn().mockResolvedValue(undefined) as any;
    (service as any)._reconcileMatchingsAfterPublish = jest.fn().mockResolvedValue(undefined);
    (service as any)._reconcileAssetLinksAfterPublish = jest.fn().mockResolvedValue(undefined);
    (service as any)._reconcileChannelListingsAfterPublish = jest.fn().mockResolvedValue(undefined);
    (service as any)._validateDigitalAssetLinks = jest.fn().mockResolvedValue(undefined);
    (service as any)._publishVariantChangeEvents = jest.fn().mockResolvedValue(undefined);
    (service as any)._remapAddonLinksAfterPublish = jest.fn().mockResolvedValue(undefined);
    (service as any).getVersionVariants = jest.fn().mockResolvedValue([]);

    const draftVersion = {
      id: 'version-draft',
      masterId: 'master-1',
      status: 'draft',
      name: 'Draft',
    };
    const inactiveVersion = {
      id: 'version-inactive',
      masterId: 'master-1',
      status: 'inactive',
      name: 'Inactive',
    };
    const previousActiveVersion = {
      id: 'version-active',
      masterId: 'master-1',
      status: 'active',
    };

    (service as any).getActiveVersion = jest.fn().mockResolvedValue(previousActiveVersion);
    (service as any).getVersionById = jest.fn(async (id: string) =>
      id === draftVersion.id ? draftVersion : inactiveVersion,
    );

    await service.publishVersion('version-draft', 'user-1', tx as any);
    await service.publishVersion('version-inactive', 'user-1', tx as any);

    expect(emit).toHaveBeenNthCalledWith(1, draftVersion, previousActiveVersion, 'published', tx, undefined);
    expect(emit).toHaveBeenNthCalledWith(2, inactiveVersion, previousActiveVersion, 'rollback', tx, undefined);
  });

  it('does not apply the new check when rolling back an inactive version', async () => {
    const rows = [{ id: 'version-old', masterId: 'master-1', status: 'inactive', productCode: 'AY-10001' }];
    const query = Object.assign(Promise.resolve(rows), { limit: async () => rows });
    const chain = { where: () => query, innerJoin: () => chain };
    const { service, pricingValidator } = makeService({ select: () => ({ from: () => chain }) });
    jest.spyOn(service, 'validateProductCodeUniqueness').mockResolvedValue(undefined);
    pricingValidator.validateCalculatedPrices.mockRejectedValue(new Error('stop after price checks'));

    await expect(service.publishVersion('version-old', 'user-1')).rejects.toThrow('stop after price checks');

    expect(pricingValidator.assertPublishablePrices).not.toHaveBeenCalled();
  });

  it('일괄 세션이 잠근 draft 는 개별 발행할 수 없다', async () => {
    const { service } = makeService();
    const version = {
      id: 'version-locked',
      masterId: 'master-1',
      status: 'draft',
      name: 'Locked Draft',
      bulkSessionId: '0198f000-0000-7000-8000-000000000001',
    };
    jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);

    await expect(service.publishVersion(version.id, 'user-1')).rejects.toThrow(
      '일괄 등록 세션이 관리하는 상품입니다. 세션 화면에서 일괄 발행해 주세요.',
    );
  });

  it('rejects a stale expected active head before making publication changes', async () => {
    const { service } = makeService();
    jest
      .spyOn(service as any, 'getVersionById')
      .mockResolvedValue({ id: 'draft', masterId: 'master', status: 'draft' });
    const lock = jest.fn().mockResolvedValue([{ id: 'operator-new-head' }]);
    const tx = { select: jest.fn(() => ({ from: () => ({ where: () => ({ for: lock }) }) })), update: jest.fn() };

    await expect(
      service.publishVersion('draft', 'user', tx as any, { expectedActiveVersionId: 'old' }),
    ).rejects.toThrow('활성 버전이 변경');
    expect(lock).toHaveBeenCalledWith('update');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('일괄 세션에 잠기지 않은 draft 는 그대로 발행된다', async () => {
    const { service } = makeService();
    const version = {
      id: 'version-unlocked',
      masterId: 'master-1',
      status: 'draft',
      name: 'Unlocked Draft',
      bulkSessionId: null,
    };
    const tx = {
      execute: jest.fn().mockResolvedValue([{ next: 10001 }]),
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn().mockResolvedValue(undefined),
        })),
      })),
    };

    jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue(null);
    jest.spyOn(service as any, '_validateVariantCodeUniqueness').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'validateProductCodeUniqueness').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_reconcileMatchingsAfterPublish').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_reconcileAssetLinksAfterPublish').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_reconcileChannelListingsAfterPublish').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_validateDigitalAssetLinks').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_publishVariantChangeEvents').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_emitActiveVersionChangedEvent').mockResolvedValue(undefined);
    jest.spyOn(service as any, '_remapAddonLinksAfterPublish').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'getVersionVariants').mockResolvedValue([]);

    await expect(service.publishVersion(version.id, 'user-1', tx as any)).resolves.toBeUndefined();
  });

  it('품번코드가 비어 있으면 발행 시 AY- 순번으로 발번한다', async () => {
    const { service } = makeService();
    const version = {
      id: 'version-nocode',
      masterId: 'master-1',
      status: 'draft',
      name: 'No Code',
      productCode: null,
      bulkSessionId: null,
    };
    const sets: any[] = [];
    const tx = {
      execute: jest.fn().mockResolvedValue([{ next: 10042 }]),
      update: jest.fn(() => ({
        set: jest.fn((v: any) => {
          sets.push(v);
          return { where: jest.fn().mockResolvedValue(undefined) };
        }),
      })),
    };
    jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue(null);
    for (const m of [
      '_validateVariantCodeUniqueness',
      'validateProductCodeUniqueness',
      '_reconcileMatchingsAfterPublish',
      '_reconcileAssetLinksAfterPublish',
      '_reconcileChannelListingsAfterPublish',
      '_validateDigitalAssetLinks',
      '_publishVariantChangeEvents',
      '_emitActiveVersionChangedEvent',
      '_remapAddonLinksAfterPublish',
    ])
      jest.spyOn(service as any, m).mockResolvedValue(undefined);
    jest.spyOn(service as any, 'getVersionVariants').mockResolvedValue([]);

    await service.publishVersion(version.id, 'user-1', tx as any);

    expect(sets).toContainEqual({ productCode: 'AY-10042' });
    expect(version.productCode).toBe('AY-10042');
  });

  it('publish fails when a linked product gained addons after linking', async () => {
    const { service, productAddons } = makeService();
    const addons = [{ masterId: 'master-2', variantId: 'variant-2', label: null, sortOrder: 0 }];
    const version = {
      id: 'version-addons',
      masterId: 'master-1',
      status: 'draft',
      name: 'With Addons',
      productCode: 'AY-1',
      bulkSessionId: null,
      addons,
    };
    const tx = { execute: jest.fn(), update: jest.fn() };
    jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue(null);
    for (const m of ['_validateVariantCodeUniqueness', 'validateProductCodeUniqueness', '_validateDigitalAssetLinks'])
      jest.spyOn(service as any, m).mockResolvedValue(undefined);
    productAddons.assertValid.mockRejectedValue(new Error('linked product has addons'));

    await expect(service.publishVersion(version.id, 'user-1', tx as any)).rejects.toThrow('linked product has addons');
    expect(productAddons.assertValid).toHaveBeenCalledWith('master-1', addons, tx);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('moves addon links to copied-on-write variants and republishes only masters whose active version changed', async () => {
    const { service, productAddons } = makeService();
    const tx = {};
    jest
      .spyOn(service as any, '_getVersionVariantsWithOptionValues')
      .mockImplementation(async (versionId: unknown) =>
        versionId === 'b-prev'
          ? [{ variantId: 'old-red', optionValueIds: ['red'] }]
          : [{ variantId: 'new-red', optionValueIds: ['red'] }],
      );
    productAddons.remapLinkedVariants.mockResolvedValue(['master-a']);
    const activeOfA = { id: 'a-active', masterId: 'master-a' };
    const getActive = jest.spyOn(service, 'findActiveVersion').mockResolvedValue(activeOfA as any);
    const emit = jest.spyOn(service as any, '_emitActiveVersionChangedEvent').mockResolvedValue(undefined);

    await (service as any)._remapAddonLinksAfterPublish('master-b', 'b-new', 'b-prev', tx);

    expect(productAddons.remapLinkedVariants).toHaveBeenCalledWith('master-b', new Map([['old-red', 'new-red']]), tx);
    expect(getActive).toHaveBeenCalledWith('master-a', tx);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(activeOfA, null, 'published', tx);
  });

  it('does not republish a linking product that lost its active version meanwhile', async () => {
    const { service, productAddons } = makeService();
    const tx = {};
    jest
      .spyOn(service as any, '_getVersionVariantsWithOptionValues')
      .mockImplementation(async (versionId: unknown) =>
        versionId === 'b-prev'
          ? [{ variantId: 'old-red', optionValueIds: ['red'] }]
          : [{ variantId: 'new-red', optionValueIds: ['red'] }],
      );
    productAddons.remapLinkedVariants.mockResolvedValue(['master-a', 'master-c']);
    const activeOfC = { id: 'c-active', masterId: 'master-c' };
    jest
      .spyOn(service, 'findActiveVersion')
      .mockImplementation(async (masterId: string) => (masterId === 'master-c' ? (activeOfC as any) : null));
    const emit = jest.spyOn(service as any, '_emitActiveVersionChangedEvent').mockResolvedValue(undefined);

    await expect(
      (service as any)._remapAddonLinksAfterPublish('master-b', 'b-new', 'b-prev', tx),
    ).resolves.toBeUndefined();

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(activeOfC, null, 'published', tx);
  });

  it('skips addon link remapping when the product was never published before', async () => {
    const { service, productAddons } = makeService();
    jest.spyOn(service as any, '_latestUnpublishedVersionId').mockResolvedValue(null);

    await (service as any)._remapAddonLinksAfterPublish('master-b', 'b-new', null, {});

    expect(productAddons.remapLinkedVariants).not.toHaveBeenCalled();
  });

  it('maps against the latest unpublished version when the product has no active version', async () => {
    const { service, productAddons } = makeService();
    const tx = {};
    const latest = jest.spyOn(service as any, '_latestUnpublishedVersionId').mockResolvedValue('b-unpublished');
    jest
      .spyOn(service as any, '_getVersionVariantsWithOptionValues')
      .mockImplementation(async (versionId: unknown) =>
        versionId === 'b-unpublished'
          ? [{ variantId: 'old-red', optionValueIds: ['red'] }]
          : [{ variantId: 'new-red', optionValueIds: ['red'] }],
      );

    await (service as any)._remapAddonLinksAfterPublish('master-b', 'b-new', null, tx);

    expect(latest).toHaveBeenCalledWith('master-b', 'b-new', tx);
    expect(productAddons.remapLinkedVariants).toHaveBeenCalledWith('master-b', new Map([['old-red', 'new-red']]), tx);
  });

  it('takes the addon link lock before the product lock on every publish', async () => {
    for (const addons of [[{ masterId: 'master-2', variantId: 'variant-2', label: null, sortOrder: 0 }], []]) {
      const { service, productAddons } = makeService();
      const version = {
        id: 'v-lock',
        masterId: 'master-1',
        status: 'draft',
        name: 'Lock',
        productCode: 'AY-1',
        bulkSessionId: null,
        addons,
      };
      const tx = { execute: jest.fn(), update: jest.fn() };
      jest.mocked(lockProductAddonLinks).mockClear();
      jest.mocked(lockProductMasters).mockClear();
      jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);
      jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue(null);
      for (const m of ['_validateVariantCodeUniqueness', 'validateProductCodeUniqueness', '_validateDigitalAssetLinks'])
        jest.spyOn(service as any, m).mockResolvedValue(undefined);
      productAddons.assertValid.mockRejectedValue(new Error('stop'));

      await expect(service.publishVersion(version.id, 'user-1', tx as any)).rejects.toThrow('stop');
      expect(lockProductAddonLinks).toHaveBeenCalledWith(tx);
      expect(jest.mocked(lockProductAddonLinks).mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(lockProductMasters).mock.invocationCallOrder[0],
      );
    }
  });

  it('품번코드가 이미 있으면 발번하지 않고 그대로 둔다', async () => {
    const { service } = makeService();
    const version = {
      id: 'version-hascode',
      masterId: 'master-1',
      status: 'draft',
      name: 'Has Code',
      productCode: 'cafe24-2203',
      bulkSessionId: null,
    };
    const tx = {
      execute: jest.fn(),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
    };
    jest.spyOn(service as any, 'getVersionById').mockResolvedValue(version);
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue(null);
    for (const m of [
      '_validateVariantCodeUniqueness',
      'validateProductCodeUniqueness',
      '_reconcileMatchingsAfterPublish',
      '_reconcileAssetLinksAfterPublish',
      '_reconcileChannelListingsAfterPublish',
      '_validateDigitalAssetLinks',
      '_publishVariantChangeEvents',
      '_emitActiveVersionChangedEvent',
      '_remapAddonLinksAfterPublish',
    ])
      jest.spyOn(service as any, m).mockResolvedValue(undefined);
    jest.spyOn(service as any, 'getVersionVariants').mockResolvedValue([]);

    await service.publishVersion(version.id, 'user-1', tx as any);

    // 발번 쿼리(advisory lock) 자체가 돌지 않아야 한다
    expect(tx.execute).not.toHaveBeenCalled();
    expect(version.productCode).toBe('cafe24-2203');
  });

  it('updateRequiresMembership: active 버전의 구매 제약을 upsert 하고 이벤트를 1회 발행한다', async () => {
    const { service, productPublisher, projectionSnapshotAssembler, purchaseConstraints } = makeService();
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot: { name: 'N' },
      categoryIds: [],
      primaryCategoryId: null,
    });
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue({ id: 'v1', masterId: 'm1', name: 'N' });
    const tx = {} as any;

    await service.updateRequiresMembership('m1', true, 'user-1', tx);

    expect(purchaseConstraints.upsertForVersion).toHaveBeenCalledWith(
      'm1',
      'v1',
      { requiresMembership: true, lifetimeQuantityLimit: null },
      tx,
    );
    expect(productPublisher.enqueue).toHaveBeenCalledTimes(1);
    expect(productPublisher.enqueue.mock.calls[0][0].payload.changeReason).toBe('published');
  });

  it('updateRequiresMembership: 기존 lifetimeQuantityLimit 을 보존한다', async () => {
    const { service, projectionSnapshotAssembler, purchaseConstraints } = makeService();
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot: { name: 'N' },
      categoryIds: [],
      primaryCategoryId: null,
    });
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue({ id: 'v1', masterId: 'm1', name: 'N' });
    purchaseConstraints.getForVersion.mockResolvedValue({
      id: 'c1',
      requiresMembership: false,
      lifetimeQuantityLimit: 3,
    });

    await service.updateRequiresMembership('m1', true, 'user-1', {} as any);

    expect(purchaseConstraints.upsertForVersion).toHaveBeenCalledWith(
      'm1',
      'v1',
      { requiresMembership: true, lifetimeQuantityLimit: 3 },
      expect.anything(),
    );
  });

  it('updateExposurePolicy: 제공된 플래그만 set 하고 이벤트를 published로 1회 발행한다', async () => {
    const { service, productPublisher, projectionSnapshotAssembler } = makeService();
    projectionSnapshotAssembler.assembleActiveVersionSnapshot.mockResolvedValue({
      snapshot: { name: 'N' },
      categoryIds: [],
      primaryCategoryId: null,
    });
    jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue({ id: 'v1', masterId: 'm1', name: 'N' });

    const where = jest.fn().mockResolvedValue(undefined);
    const set = jest.fn().mockReturnValue({ where });
    const tx = { update: jest.fn().mockReturnValue({ set }) } as any;

    await service.updateExposurePolicy(
      'm1',
      { isVisibleToMembersOnly: true, hideMembershipPriceForNonMembers: false },
      'user-1',
      tx,
    );

    const setArg = set.mock.calls[0][0];
    expect(setArg).toMatchObject({
      isVisibleToMembersOnly: true,
      hideMembershipPriceForNonMembers: false,
      isMembershipOnly: false, // deprecated 컬럼 미러
    });
    expect(setArg.isOverseas).toBeUndefined(); // 미제공 플래그는 건드리지 않음
    expect(productPublisher.enqueue).toHaveBeenCalledTimes(1);
    const [event, txArg] = productPublisher.enqueue.mock.calls[0];
    expect(event.payload.changeReason).toBe('published');
    expect(txArg).toBe(tx);

    const [auditTx, audit] = jest.mocked(recordProductAudit).mock.calls.at(-1)!;
    expect(auditTx).toBe(tx);
    expect(audit).toMatchObject({ masterId: 'm1', versionId: 'v1', action: 'exposure_updated', userId: 'user-1' });
    expect(audit.changes).toMatchObject({ isVisibleToMembersOnly: { old: null, new: true } });
    expect(audit.changes).not.toHaveProperty('updatedAt');
  });

  describe('발행 감사 기록', () => {
    const price = (variantId: string, basePrice: number) => ({
      variantId,
      basePrice,
      membershipPrice: basePrice - 400,
      tieredPrices: [],
    });

    const combos: Record<string, string[]> = { va: ['red'], vb: ['red'], vc: ['blue'] };

    async function publishWithPrices(oldPrices: unknown[], newPrices: unknown[]) {
      const { service, priceCacheService } = makeService();
      const tx = { update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn() })) })) };
      jest
        .spyOn(service as any, 'getVersionById')
        .mockResolvedValue({ id: 'v2', masterId: 'm1', status: 'draft', productCode: 'AY-1', bulkSessionId: null });
      jest.spyOn(service as any, 'getActiveVersion').mockResolvedValue({ id: 'v1', masterId: 'm1', status: 'active' });
      for (const m of [
        '_validateVariantCodeUniqueness',
        'validateProductCodeUniqueness',
        '_reconcileMatchingsAfterPublish',
        '_reconcileAssetLinksAfterPublish',
        '_reconcileChannelListingsAfterPublish',
        '_validateDigitalAssetLinks',
        '_publishVariantChangeEvents',
        '_emitActiveVersionChangedEvent',
        '_remapAddonLinksAfterPublish',
      ])
        jest.spyOn(service as any, m).mockResolvedValue(undefined);
      jest.spyOn(service as any, 'getVersionVariants').mockResolvedValue([]);
      jest
        .spyOn(service as any, '_attachOptionValues')
        .mockImplementation((ids: unknown) =>
          Promise.resolve((ids as string[]).map((variantId) => ({ variantId, optionValueIds: combos[variantId] }))),
        );
      jest.spyOn(service, 'compareVersions').mockResolvedValue([
        { field: 'name', oldValue: 'A', newValue: 'B' },
        { field: 'status', oldValue: 'active', newValue: 'draft' },
      ]);
      priceCacheService.getCachedPriceSetsByVersion.mockImplementation((id: string) =>
        Promise.resolve(id === 'v1' ? oldPrices : newPrices),
      );

      await service.publishVersion('v2', 'user-1', tx as any);
      return jest.mocked(recordProductAudit).mock.calls.at(-1)![1];
    }

    it('직전 active 와의 필드 차이와 가격 변경을 이전/이후 값으로 남긴다', async () => {
      const audit = await publishWithPrices([price('va', 4000)], [price('va', 3500)]);

      expect(audit).toMatchObject({ masterId: 'm1', versionId: 'v2', action: 'published', userId: 'user-1' });
      expect(audit.changes).toEqual({
        name: { old: 'A', new: 'B' },
        prices: { old: [price('va', 4000)], new: [price('va', 3500)] },
      });
    });

    it('옵션끼리 가격이 서로 바뀌어도 변경으로 남긴다', async () => {
      const audit = await publishWithPrices(
        [price('va', 4000), price('vc', 5000)],
        [price('va', 5000), price('vc', 4000)],
      );

      expect(audit.changes).toHaveProperty('prices');
    });

    it('variantId 만 바뀌고 같은 옵션의 가격이 같으면 가격 변경으로 남기지 않는다', async () => {
      const audit = await publishWithPrices([price('va', 4000)], [price('vb', 4000)]);

      expect(audit.changes).not.toHaveProperty('prices');
    });
  });
});

describe('ProductVersionsService copy mappings', () => {
  function makeService() {
    const productPublisher = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      enqueue: jest.fn().mockResolvedValue(undefined),
    };

    return new ProductVersionsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productPublisher as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        copyMapping: async () => undefined,
        deleteForVersion: async () => undefined,
        assertCompatibleWithPrices: async () => undefined,
      } as any,
      { assertValid: async () => undefined, remapLinkedVariants: async () => [] } as any,
      Object.create(ProductSkuMappingService.prototype),
    );
  }

  function makeTx() {
    const inserts: Array<{ table: unknown; values: unknown }> = [];
    const purchaseConstraintMappings = [
      {
        id: 'mapping-1',
        masterId: 'master-1',
        versionId: 'version-1',
        purchaseConstraintId: 'constraint-1',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    ];

    const rowsForTable = (table: unknown) => {
      if (table === productMasterPurchaseConstraints) {
        return purchaseConstraintMappings;
      }

      return [];
    };

    const withOrderBy = <T>(rows: T[]) => {
      const result = rows as T[] & { orderBy: () => Promise<T[]> };
      result.orderBy = async () => rows;
      return result;
    };

    return {
      inserts,
      select: jest.fn(() => ({
        from: jest.fn((table: unknown) => {
          const chain = {
            innerJoin: jest.fn(() => chain),
            where: jest.fn(() => withOrderBy(rowsForTable(table))),
          };

          return chain;
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: jest.fn(async (values: unknown) => {
          inserts.push({ table, values });
        }),
      })),
    };
  }

  it('copies purchase constraint mappings from the source version to the draft target', async () => {
    const service = makeService();
    const tx = makeTx();

    await (service as any)._copyMappings(tx, 'master-1', 'version-1', 'version-2');

    expect(tx.inserts).toContainEqual({
      table: productMasterPurchaseConstraints,
      values: [
        expect.objectContaining({
          masterId: 'master-1',
          versionId: 'version-2',
          purchaseConstraintId: 'constraint-1',
          createdAt: expect.any(Date),
        }),
      ],
    });
  });
});

describe('ProductVersionsService productCode publish validation', () => {
  function makeService() {
    return new ProductVersionsService(
      {} as any,
      { publishEvent: jest.fn(), enqueue: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any, // purchaseConstraints
      {
        copyMapping: async () => undefined,
        deleteForVersion: async () => undefined,
        assertCompatibleWithPrices: async () => undefined,
      } as any,
      { assertValid: async () => undefined, remapLinkedVariants: async () => [] } as any,
      Object.create(ProductSkuMappingService.prototype),
    );
  }

  function makeTx(activeVersions: Array<{ masterId: string }>): DbTransaction {
    return {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn().mockResolvedValue(activeVersions),
        })),
      })),
    } as unknown as DbTransaction;
  }

  it('allows a draft to reuse the productCode of its own active version', async () => {
    const service = makeService();
    const tx = makeTx([{ masterId: 'master-1' }]);

    await expect(
      service.validateProductCodeUniqueness({ masterId: 'master-1', productCode: 'PROD-001' }, tx),
    ).resolves.toBeUndefined();
  });

  it('rejects a productCode used by another active master', async () => {
    const service = makeService();
    const tx = makeTx([{ masterId: 'master-2' }]);

    await expect(
      service.validateProductCodeUniqueness({ masterId: 'master-1', productCode: 'PROD-001' }, tx),
    ).rejects.toThrow('productCode PROD-001 is already used by another active product');
  });
});

describe('ProductVersionsService digital asset-link publish guard', () => {
  function makeService(variantAssetLinkService: any) {
    return new ProductVersionsService(
      {} as any,
      { publishEvent: jest.fn(), enqueue: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      variantAssetLinkService,
      {} as any,
      {} as any, // purchaseConstraints
      {
        copyMapping: async () => undefined,
        deleteForVersion: async () => undefined,
        assertCompatibleWithPrices: async () => undefined,
      } as any,
      { assertValid: async () => undefined, remapLinkedVariants: async () => [] } as any,
      Object.create(ProductSkuMappingService.prototype),
    );
  }

  const physicalVersion = { id: 'v1', masterId: 'm1', fulfillmentKind: 'physical' } as any;
  const digitalVersion = { id: 'v2', masterId: 'm2', fulfillmentKind: 'digital' } as any;

  it('물리 상품은 asset link 와 무관하게 publish 검증을 통과한다', async () => {
    const link = { listAssetsForVariant: jest.fn() };
    const service = makeService(link);

    await expect((service as any)._validateDigitalAssetLinks(physicalVersion, {} as any)).resolves.toBeUndefined();
    expect(link.listAssetsForVariant).not.toHaveBeenCalled();
  });

  it('디지털 상품의 모든 변종에 다운로드 가능한 자산(파일버전 보유)이 있으면 통과한다', async () => {
    const link = { listAssetsForVariant: jest.fn().mockResolvedValue([{ id: 'a1', currentFileVersionId: 'fv1' }]) };
    const service = makeService(link);
    (service as any).getVersionVariants = jest.fn().mockResolvedValue(['var1', 'var2']);

    await expect((service as any)._validateDigitalAssetLinks(digitalVersion, {} as any)).resolves.toBeUndefined();
  });

  it('디지털 상품에 asset link 없는 변종이 있으면 publish 를 차단한다', async () => {
    const link = {
      listAssetsForVariant: jest
        .fn()
        .mockImplementation((variantId: string) =>
          Promise.resolve(variantId === 'var1' ? [{ id: 'a1', currentFileVersionId: 'fv1' }] : []),
        ),
    };
    const service = makeService(link);
    (service as any).getVersionVariants = jest.fn().mockResolvedValue(['var1', 'var2']);

    await expect((service as any)._validateDigitalAssetLinks(digitalVersion, {} as any)).rejects.toThrow(
      'asset link 없는 변종',
    );
  });

  it('asset link 는 있으나 파일 버전이 없으면(다운로드 불가) publish 를 차단한다', async () => {
    const link = { listAssetsForVariant: jest.fn().mockResolvedValue([{ id: 'a1', currentFileVersionId: null }]) };
    const service = makeService(link);
    (service as any).getVersionVariants = jest.fn().mockResolvedValue(['var1']);

    await expect((service as any)._validateDigitalAssetLinks(digitalVersion, {} as any)).rejects.toThrow(
      '파일 버전이 없어 다운로드 불가',
    );
  });
});

describe('ProductVersionsService deleteDraftVersion purchase constraint cleanup', () => {
  type VersionRow = {
    id: string;
    masterId: string;
    status: string;
  };

  type PurchaseConstraintRow = {
    id: string;
    requiresMembership: boolean;
    lifetimeQuantityLimit: number | null;
  };

  type PurchaseConstraintMappingRow = {
    id: string;
    masterId: string;
    versionId: string;
    purchaseConstraintId: string;
  };

  function makeService() {
    const productPublisher = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      enqueue: jest.fn().mockResolvedValue(undefined),
    };

    return new ProductVersionsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productPublisher as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        copyMapping: async () => undefined,
        deleteForVersion: async () => undefined,
        assertCompatibleWithPrices: async () => undefined,
      } as any,
      { assertValid: async () => undefined, remapLinkedVariants: async () => [] } as any,
      Object.create(ProductSkuMappingService.prototype),
    );
  }

  function makeDeleteDraftTx(input: {
    versions: VersionRow[];
    purchaseConstraints: PurchaseConstraintRow[];
    purchaseConstraintMappings: PurchaseConstraintMappingRow[];
  }) {
    const state = {
      versions: [...input.versions],
      purchaseConstraints: [...input.purchaseConstraints],
      purchaseConstraintMappings: [...input.purchaseConstraintMappings],
      optionGroupDisplays: [],
      optionValueDisplays: [],
      optionGroupMappings: [],
      variantMappings: [],
      tagValueMappings: [],
      pricingRuleMappings: [],
    };

    const rowsForTable = (table: unknown) => {
      if (table === productMasterVersions) return state.versions;
      if (table === productPurchaseConstraints) return state.purchaseConstraints;
      if (table === productMasterPurchaseConstraints) return state.purchaseConstraintMappings;
      if (table === productOptionGroupDisplays) return state.optionGroupDisplays;
      if (table === productOptionValueDisplays) return state.optionValueDisplays;
      if (table === productMasterOptionGroups) return state.optionGroupMappings;
      if (table === productMasterVariants) return state.variantMappings;
      if (table === productTagValues) return state.tagValueMappings;
      if (table === productMasterPricingRules) return state.pricingRuleMappings;
      return [];
    };

    const columnToRowKey: Record<string, string> = {
      id: 'id',
      master_id: 'masterId',
      version_id: 'versionId',
      purchase_constraint_id: 'purchaseConstraintId',
      variant_id: 'variantId',
      pricing_rule_id: 'pricingRuleId',
    };

    const isColumnChunk = (chunk: any) => chunk && typeof chunk.name === 'string' && chunk.table;
    const isParamChunk = (chunk: any) =>
      chunk &&
      Object.prototype.hasOwnProperty.call(chunk, 'value') &&
      Object.prototype.hasOwnProperty.call(chunk, 'encoder');

    const collectPredicates = (condition: any): Array<{ column: string; value: unknown }> => {
      const chunks = condition?.queryChunks;
      if (!Array.isArray(chunks)) {
        return [];
      }

      const column = chunks.find(isColumnChunk);
      const param = chunks.find(isParamChunk);
      if (column && param) {
        return [{ column: column.name, value: param.value }];
      }

      return chunks.flatMap((chunk) => collectPredicates(chunk));
    };

    const matchesWhere = (row: Record<string, unknown>, condition: any) =>
      collectPredicates(condition).every((predicate) => {
        const key = columnToRowKey[predicate.column] ?? predicate.column;
        return row[key] === predicate.value;
      });

    const projectRows = <T extends Record<string, unknown>>(rows: T[], selection?: Record<string, unknown>) => {
      if (!selection) {
        return rows;
      }

      return rows.map((row) =>
        Object.keys(selection).reduce<Record<string, unknown>>((projected, key) => {
          projected[key] = row[key];
          return projected;
        }, {}),
      );
    };

    const withLimit = <T extends Record<string, unknown>>(rows: T[]) => {
      const result = rows as T[] & { limit: (limit: number) => Promise<T[]> };
      result.limit = async (limit: number) => rows.slice(0, limit);
      return result;
    };

    return {
      state,
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: jest.fn((table: unknown) => ({
          where: jest.fn((condition: unknown) =>
            withLimit(
              projectRows(
                rowsForTable(table).filter((row) => matchesWhere(row, condition)),
                selection,
              ),
            ),
          ),
        })),
      })),
      delete: jest.fn((table: unknown) => ({
        where: jest.fn((condition: unknown) => {
          const rows = rowsForTable(table);
          const deletedRows: Record<string, unknown>[] = [];

          for (let index = rows.length - 1; index >= 0; index -= 1) {
            if (matchesWhere(rows[index], condition)) {
              deletedRows.push(rows[index]);
              rows.splice(index, 1);
            }
          }

          if (table === productMasterVersions) {
            for (const version of deletedRows) {
              for (let index = state.purchaseConstraintMappings.length - 1; index >= 0; index -= 1) {
                if (state.purchaseConstraintMappings[index].versionId === version.id) {
                  state.purchaseConstraintMappings.splice(index, 1);
                }
              }
            }
          }
        }),
      })),
    };
  }

  it('deletes a draft-only purchase constraint row after removing the draft mapping', async () => {
    const service = makeService();
    const tx = makeDeleteDraftTx({
      versions: [{ id: 'draft-version-id', masterId: 'master-id', status: 'draft' }],
      purchaseConstraints: [{ id: 'constraint-id', requiresMembership: true, lifetimeQuantityLimit: 3 }],
      purchaseConstraintMappings: [
        {
          id: 'mapping-id',
          masterId: 'master-id',
          versionId: 'draft-version-id',
          purchaseConstraintId: 'constraint-id',
        },
      ],
    });

    await service.deleteDraftVersion('draft-version-id', tx as any);

    expect(tx.state.purchaseConstraintMappings).toEqual([]);
    expect(tx.state.purchaseConstraints).toEqual([]);
  });

  it('keeps a shared purchase constraint row when another version mapping still references it', async () => {
    const service = makeService();
    const tx = makeDeleteDraftTx({
      versions: [{ id: 'draft-version-id', masterId: 'master-id', status: 'draft' }],
      purchaseConstraints: [{ id: 'constraint-id', requiresMembership: true, lifetimeQuantityLimit: 3 }],
      purchaseConstraintMappings: [
        {
          id: 'draft-mapping-id',
          masterId: 'master-id',
          versionId: 'draft-version-id',
          purchaseConstraintId: 'constraint-id',
        },
        {
          id: 'active-mapping-id',
          masterId: 'master-id',
          versionId: 'active-version-id',
          purchaseConstraintId: 'constraint-id',
        },
      ],
    });

    await service.deleteDraftVersion('draft-version-id', tx as any);

    expect(tx.state.purchaseConstraintMappings).toEqual([
      {
        id: 'active-mapping-id',
        masterId: 'master-id',
        versionId: 'active-version-id',
        purchaseConstraintId: 'constraint-id',
      },
    ]);
    expect(tx.state.purchaseConstraints).toEqual([
      { id: 'constraint-id', requiresMembership: true, lifetimeQuantityLimit: 3 },
    ]);
  });
});

describe('ProductVersionsService.getMyDraftVersions', () => {
  function makeBareService() {
    return new ProductVersionsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any, // purchaseConstraints
      {
        copyMapping: async () => undefined,
        deleteForVersion: async () => undefined,
        assertCompatibleWithPrices: async () => undefined,
      } as any,
      { assertValid: async () => undefined, remapLinkedVariants: async () => [] } as any,
      Object.create(ProductSkuMappingService.prototype),
    );
  }

  it('returns caller drafts with a count-based total (not the page length)', async () => {
    const rows = [
      {
        masterId: 'm1',
        versionId: 'v1',
        name: 'A',
        thumbnail: null,
        brand: null,
        productType: 'regular_sale',
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-06T00:00:00.000Z'),
      },
    ];
    const tx: any = {
      select: jest.fn(() => {
        const builder: any = {
          from: () => builder,
          innerJoin: () => builder,
          leftJoin: () => builder,
          where: () => builder,
          orderBy: () => builder,
          limit: () => builder,
          offset: () => Promise.resolve(rows),
          // count 쿼리는 .where() 결과를 await → then 으로 [{ value }] 반환
          then: (resolve: any, reject: any) => Promise.resolve([{ value: 7 }]).then(resolve, reject),
        };
        return builder;
      }),
    };

    const service = makeBareService();
    const result = await service.getMyDraftVersions('user-1', { page: 2, limit: 10 }, tx);

    expect(result.total).toBe(7);
    expect(result.page).toBe(2);
    expect(result.limit).toBe(10);
    expect(result.data).toEqual(rows);
  });
});

describe('planChannelListingReconciliation (#652)', () => {
  const plan = (
    candidates: VariantOptionCombo[],
    next: VariantOptionCombo[],
    listings: ReconcilableListing[],
    isDigital = false,
  ): ChannelListingReconciliationPlan => planChannelListingReconciliation(candidates, next, listings, isDigital);
  const combo = (variantId: string, ...optionValueIds: string[]): VariantOptionCombo => ({
    variantId,
    optionValueIds,
  });
  const listing = (id: string, variantId: string, { external = true, isActive = true } = {}): ReconcilableListing => ({
    id,
    variantId,
    isExternalMarketplace: external,
    isActive,
  });

  it('옵션 조합이 같은 twin 이 새 버전에 있으면 그 variant 로 재지정한다', () => {
    expect(plan([combo('v-old', 'red', 'L')], [combo('v-new', 'L', 'red')], [listing('l-1', 'v-old')])).toEqual({
      updates: [{ listingId: 'l-1', newVariantId: 'v-new', deactivate: false }],
    });
  });

  it('짝이 없으면 리스팅을 끈다', () => {
    expect(plan([combo('v-old', 'red')], [combo('v-other', 'blue')], [listing('l-1', 'v-old')])).toEqual({
      updates: [{ listingId: 'l-1', newVariantId: null, deactivate: true }],
    });
  });

  it('이미 꺼진 리스팅은 짝이 없어도 다시 끄지 않는다', () => {
    expect(
      plan([combo('v-old', 'red')], [combo('v-other', 'blue')], [listing('l-1', 'v-old', { isActive: false })]),
    ).toEqual({ updates: [] });
  });

  it('이미 꺼진 리스팅도 짝이 있으면 포인터만 옮긴다 (되살리지는 않는다)', () => {
    // 재지정해 두지 않으면 그 행은 죽은 variant 를 가리킨 채 남아 재활성도 재등록도 막힌다.
    expect(
      plan([combo('v-old', 'red')], [combo('v-new', 'red')], [listing('l-1', 'v-old', { isActive: false })]),
    ).toEqual({ updates: [{ listingId: 'l-1', newVariantId: 'v-new', deactivate: false }] });
  });

  it('CoW 가 없어 variant 행이 새 버전에도 그대로면 아무것도 하지 않는다', () => {
    expect(plan([combo('v-1', 'red')], [combo('v-1', 'red')], [listing('l-1', 'v-1')])).toEqual({ updates: [] });
  });

  it('옵션 없는 기본 품목(조합 빈 배열)도 twin 으로 재지정한다', () => {
    expect(plan([combo('v-old')], [combo('v-new')], [listing('l-1', 'v-old')])).toEqual({
      updates: [{ listingId: 'l-1', newVariantId: 'v-new', deactivate: false }],
    });
  });

  it('새 버전에 같은 옵션 조합이 둘이면 모호하므로 재지정하지 않고 끈다', () => {
    expect(
      plan([combo('v-old', 'red')], [combo('v-a', 'red'), combo('v-b', 'red')], [listing('l-1', 'v-old')]),
    ).toEqual({ updates: [{ listingId: 'l-1', newVariantId: null, deactivate: true }] });
  });

  it('새 버전이 디지털이면 외부 마켓 리스팅은 끄되 twin 으로 옮겨 복구 가능하게 남긴다', () => {
    expect(plan([combo('v-old', 'red')], [combo('v-new', 'red')], [listing('l-naver', 'v-old')], true)).toEqual({
      updates: [{ listingId: 'l-naver', newVariantId: 'v-new', deactivate: true }],
    });
  });

  it('CoW 가 없어도 새 버전이 디지털이면 외부 마켓 리스팅을 끈다', () => {
    // fulfillmentKind 만 바꿔 publish 하면 품목이 복제되지 않는다 — 그래도 막아야 한다.
    expect(plan([combo('v-1', 'red')], [combo('v-1', 'red')], [listing('l-naver', 'v-1')], true)).toEqual({
      updates: [{ listingId: 'l-naver', newVariantId: null, deactivate: true }],
    });
  });

  it('새 버전이 디지털이어도 자사몰 리스팅은 twin 으로 재지정만 한다', () => {
    expect(
      plan([combo('v-old', 'red')], [combo('v-new', 'red')], [listing('l-medusa', 'v-old', { external: false })], true),
    ).toEqual({ updates: [{ listingId: 'l-medusa', newVariantId: 'v-new', deactivate: false }] });
  });

  it('한 variant 에 리스팅이 여럿이면 전부 같은 판정을 받는다', () => {
    expect(
      plan([combo('v-old', 'red')], [combo('v-new', 'red')], [listing('l-1', 'v-old'), listing('l-2', 'v-old')]),
    ).toEqual({
      updates: [
        { listingId: 'l-1', newVariantId: 'v-new', deactivate: false },
        { listingId: 'l-2', newVariantId: 'v-new', deactivate: false },
      ],
    });
  });
});

describe('_reconcileChannelListingsAfterPublish (#652)', () => {
  // drizzle 체인 mock: select 호출마다 큐의 다음 결과, update 는 set() 인자를 기록.
  function makeTx(results: any[]) {
    let i = 0;
    const updates: any[] = [];
    const wheres: any[] = [];
    const chain = () => {
      const result = results[i++];
      const c: any = {};
      for (const m of ['from', 'innerJoin', 'where', 'limit', 'orderBy']) c[m] = () => c;
      c.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
      return c;
    };
    const tx: any = {
      select: () => chain(),
      selectDistinct: () => chain(),
      update: () => ({
        set: (v: any) => {
          updates.push(v);
          return {
            where: (predicate: any) => {
              wheres.push(predicate);
              return Promise.resolve(undefined);
            },
          };
        },
      }),
    };
    return { tx, updates, wheres };
  }

  const makeSvc = () => {
    const service = Object.create(ProductVersionsService.prototype);
    service.logger = { log: jest.fn(), debug: jest.fn(), warn: jest.fn() };
    return service;
  };

  // 큐 순서: master variant id → 리스팅 → 새 버전 variant id → 새 버전 옵션값 → 후보 옵션값
  it('채널 매핑이 없으면 두 쿼리로 끝낸다', async () => {
    const { tx, updates } = makeTx([[{ variantId: 'v-1' }], []]);
    await makeSvc()._reconcileChannelListingsAfterPublish('master-1', 'version-2', false, tx);
    expect(updates).toEqual([]);
  });

  it('새 버전에 품목이 하나도 없으면 리스팅을 건드리지 않는다', async () => {
    // 빈 버전 publish 가 그 master 의 채널 매핑을 통째로 꺼버리는 사고를 막는 가드.
    const { tx, updates } = makeTx([
      [{ variantId: 'v-old' }],
      [{ id: 'l-1', variantId: 'v-old', isActive: true, site: 'naver' }],
      [],
    ]);
    await makeSvc()._reconcileChannelListingsAfterPublish('master-1', 'version-2', false, tx);
    expect(updates).toEqual([]);
  });

  it('활성 버전이 없던 master 여도(판매중지 후 재개통) 옛 variant 리스팅을 승계한다', async () => {
    const { tx, updates } = makeTx([
      [{ variantId: 'v-new' }, { variantId: 'v-old' }],
      [{ id: 'l-1', variantId: 'v-old', isActive: true, site: 'naver' }],
      [{ variantId: 'v-new' }],
      [{ variantId: 'v-new', optionValueId: 'red' }],
      [
        { variantId: 'v-new', optionValueId: 'red' },
        { variantId: 'v-old', optionValueId: 'red' },
      ],
    ]);
    await makeSvc()._reconcileChannelListingsAfterPublish('master-1', 'version-2', false, tx);
    expect(updates).toEqual([{ variantId: 'v-new', updatedAt: expect.any(Date) }]);
  });

  it('짝이 없으면 리스팅을 비활성으로 UPDATE 한다', async () => {
    const { tx, updates } = makeTx([
      [{ variantId: 'v-new' }, { variantId: 'v-old' }],
      [{ id: 'l-1', variantId: 'v-old', isActive: true, site: 'naver' }],
      [{ variantId: 'v-new' }],
      [{ variantId: 'v-new', optionValueId: 'blue' }],
      [
        { variantId: 'v-new', optionValueId: 'blue' },
        { variantId: 'v-old', optionValueId: 'red' },
      ],
    ]);
    await makeSvc()._reconcileChannelListingsAfterPublish('master-1', 'version-2', false, tx);
    expect(updates).toEqual([{ isActive: false, updatedAt: expect.any(Date) }]);
  });

  it('CoW 가 없어도 디지털 전환이면 외부 마켓 리스팅을 한 문장으로 끈다', async () => {
    const { tx, updates, wheres } = makeTx([
      [{ variantId: 'v-1' }],
      [
        { id: 'l-1', variantId: 'v-1', isActive: true, site: 'naver' },
        { id: 'l-2', variantId: 'v-1', isActive: true, site: 'coupang' },
        { id: 'l-3', variantId: 'v-1', isActive: true, site: 'medusa' },
      ],
      [{ variantId: 'v-1' }],
      [{ variantId: 'v-1', optionValueId: 'red' }],
      [{ variantId: 'v-1', optionValueId: 'red' }],
    ]);
    await makeSvc()._reconcileChannelListingsAfterPublish('master-1', 'version-2', true, tx);
    // 외부 둘만, 판정이 같으므로 UPDATE 는 한 번으로 묶인다. 자사몰은 손대지 않는다.
    expect(updates).toEqual([{ isActive: false, updatedAt: expect.any(Date) }]);
    expect(wheres).toHaveLength(1);
  });
});
