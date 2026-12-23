import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { BadRequestError } from '@app/shared';
import { PricingValidatorService } from './pricing-validator.service';
import { PricingCalculatorService } from './pricing-calculator.service';
import { pricingRules, productOptionValues, variantOptionValues } from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { QuantityDiscountReader } from './quantity-discount.reader';
import { pricingRulesSetSchema } from './dto';

// 라이브 데이터의 지배적 형태: order=1 base 룰이 all_variants 가 아니라 variants 로 variant 를 콕 집는다.
// 예전 스키마는 이걸 거절해서 가격정책 저장이 전 상품에서 막혔다 (라이브 10,760/10,809 버전).
const realWorldRules = {
  basePriceRules: [
    {
      layer: 'base_price' as const,
      order: 1,
      scopeType: 'variants' as const,
      scopeTargetIds: ['11111111-1111-4111-8111-111111111111'],
      operationType: 'override' as const,
      operationValue: 117500,
    },
  ],
  membershipPriceRules: [
    {
      layer: 'membership_price' as const,
      order: 1,
      scopeType: 'variants' as const,
      scopeTargetIds: ['11111111-1111-4111-8111-111111111111'],
      operationType: 'override' as const,
      operationValue: 100000,
    },
  ],
};

describe('pricingRulesSetSchema', () => {
  it('order=1 base 룰이 variants 스코프여도 통과한다 (커버리지 검사는 서비스가 한다)', () => {
    expect(pricingRulesSetSchema.safeParse(realWorldRules).success).toBe(true);
  });

  it('base 룰이 아예 없어도 통과한다', () => {
    const result = pricingRulesSetSchema.safeParse({ ...realWorldRules, basePriceRules: [] });
    expect(result.success).toBe(true);
  });

  it('같은 레이어 안 order 중복은 여전히 거절한다', () => {
    const result = pricingRulesSetSchema.safeParse({
      ...realWorldRules,
      basePriceRules: [realWorldRules.basePriceRules[0], { ...realWorldRules.basePriceRules[0] }],
    });
    expect(result.success).toBe(false);
  });
});

const VARIANT_A = '11111111-1111-4111-8111-111111111111';
const VARIANT_B = '22222222-2222-4222-8222-222222222222';

async function makeService({
  variantIds,
  inactiveVariantIds = [],
  optionValueIdsPerVariant = [],
  savedRules = [],
}: {
  variantIds: string[];
  inactiveVariantIds?: string[];
  optionValueIdsPerVariant?: string[];
  savedRules?: unknown[];
}) {
  const rows = variantIds.map((id) => ({
    id,
    variantId: id,
    masterId: 'master-1',
    status: inactiveVariantIds.includes(id) ? 'inactive' : 'active',
  }));
  const rowsFor = (table: unknown) => {
    // 모든 variant 가 같은 옵션값을 갖는다고 두면 조건을 파싱할 필요가 없다.
    if (table === variantOptionValues) return optionValueIdsPerVariant.map((optionValueId) => ({ optionValueId }));
    if (table === productOptionValues) return [{ id: '33333333-3333-4333-8333-333333333333', masterId: 'master-1' }];
    if (table === pricingRules) return savedRules;
    return rows;
  };
  const terminal = (table: unknown) => {
    const chain = {
      where: jest.fn(() => Object.assign(Promise.resolve(rowsFor(table)), { orderBy: async () => rowsFor(table) })),
      innerJoin: jest.fn(() => chain),
    };
    return chain;
  };
  const tx = { select: jest.fn(() => ({ from: jest.fn((table: unknown) => terminal(table)) })) };

  const dbService = { run: jest.fn((fn: (trx: unknown) => unknown) => fn(tx)) };

  // 스코프 판정은 실제 계산기 로직을 쓴다 — 검증과 계산이 갈라지지 않는지가 이 테스트의 요점.
  const moduleRef = await Test.createTestingModule({
    providers: [
      PricingValidatorService,
      PricingCalculatorService,
      { provide: DbService, useValue: dbService },
      { provide: QuantityDiscountReader, useValue: { findForVersion: async () => null } },
      { provide: 'TEST_TX', useValue: tx },
    ],
  }).compile();

  return { service: moduleRef.get(PricingValidatorService), tx: moduleRef.get<DbTransaction>('TEST_TX') };
}

describe('PricingValidatorService.validateRuleSet', () => {
  it('accepts rules that leave a variant without a base price', async () => {
    const { service } = await makeService({ variantIds: [VARIANT_A, VARIANT_B] });

    await expect(service.validateRuleSet('master-1', 'version-1', realWorldRules)).resolves.toBeDefined();
    await expect(
      service.validateRuleSet('master-1', 'version-1', { basePriceRules: [], membershipPriceRules: [] }),
    ).resolves.toEqual({ basePriceRules: [], membershipPriceRules: [] });
  });

  // 버전이 바뀌며 룰이 옛 variant id 를 물고 있는 경우 (라이브 90개 버전).
  // 예전엔 validateScopeTargets 가 "Variant IDs not found" 로 저장을 통째로 막았다.
  describe('이 버전에 없는 유령 variant 타깃', () => {
    const GHOST = '99999999-9999-4999-8999-999999999999';

    it('유령만 걸러내고 살아있는 타깃은 남긴다', async () => {
      const { service } = await makeService({ variantIds: [VARIANT_A] });
      const rules = {
        ...realWorldRules,
        basePriceRules: [{ ...realWorldRules.basePriceRules[0], scopeTargetIds: [VARIANT_A, GHOST] }],
        membershipPriceRules: [],
      };
      const result = await service.validateRuleSet('master-1', 'version-1', rules);
      expect(result.basePriceRules[0].scopeTargetIds).toEqual([VARIANT_A]);
    });

    it('유령만 가리키던 룰은 통째로 빠진다', async () => {
      const { service } = await makeService({ variantIds: [VARIANT_A] });
      const rules = {
        ...realWorldRules,
        basePriceRules: [{ ...realWorldRules.basePriceRules[0], scopeTargetIds: [GHOST] }],
        membershipPriceRules: [],
      };
      const result = await service.validateRuleSet('master-1', 'version-1', rules);
      expect(result.basePriceRules).toEqual([]);
    });
  });
});

describe('PricingValidatorService.assertPublishablePrices', () => {
  const OPTION_VALUE = '33333333-3333-4333-8333-333333333333';
  const variantsRule = realWorldRules.basePriceRules[0];
  const allVariantsRule = { ...variantsRule, scopeType: 'all_variants', scopeTargetIds: null };
  const withOptionRule = { ...variantsRule, scopeType: 'with_option', scopeTargetIds: [OPTION_VALUE] };

  it('rejects publishing when an active variant has no base price rule', async () => {
    const { service, tx } = await makeService({ variantIds: [VARIANT_A, VARIANT_B], savedRules: [variantsRule] });

    const result = service.assertPublishablePrices('version-1', tx);

    await expect(result).rejects.toThrow(BadRequestError);
    await expect(result).rejects.toThrow('판매가가 없는 옵션이 1개 있습니다');
  });

  it('rejects publishing when no base price rule was saved', async () => {
    const { service, tx } = await makeService({ variantIds: [VARIANT_A], savedRules: [] });

    const result = service.assertPublishablePrices('version-1', tx);

    await expect(result).rejects.toThrow(BadRequestError);
    await expect(result).rejects.toThrow('판매가가 없는 옵션이 1개 있습니다');
  });

  it('ignores inactive variants when checking prices', async () => {
    const { service, tx } = await makeService({
      variantIds: [VARIANT_A, VARIANT_B],
      inactiveVariantIds: [VARIANT_B],
      savedRules: [variantsRule],
    });

    await expect(service.assertPublishablePrices('version-1', tx)).resolves.toBeUndefined();
  });

  it('all_variants 룰은 variant 가 몇 개든 덮는다', async () => {
    const { service, tx } = await makeService({ variantIds: [VARIANT_A, VARIANT_B], savedRules: [allVariantsRule] });

    await expect(service.assertPublishablePrices('version-1', tx)).resolves.toBeUndefined();
  });

  // 라이브에 base_price with_option 룰이 5개 있다. 이 경로가 커버리지 계산에 반영돼야 한다.
  it('with_option 룰이 가리키는 옵션값을 variant 들이 가지면 커버된 것으로 본다', async () => {
    const { service, tx } = await makeService({
      variantIds: [VARIANT_A, VARIANT_B],
      optionValueIdsPerVariant: [OPTION_VALUE],
      savedRules: [withOptionRule],
    });

    await expect(service.assertPublishablePrices('version-1', tx)).resolves.toBeUndefined();
  });

  describe('최종 판매가가 0원 이하인 옵션', () => {
    const offset = (operationValue: number) => ({
      ...allVariantsRule,
      id: 'rule-offset',
      order: 2,
      operationType: 'offset',
      operationValue,
    });
    const base = { ...allVariantsRule, id: 'rule-base', order: 1, operationValue: 1800 };

    it('덮어쓴 가격에서 같은 금액을 빼 0원이 되면 거절한다', async () => {
      const { service, tx } = await makeService({
        variantIds: [VARIANT_A, VARIANT_B],
        savedRules: [base, offset(-1800)],
      });

      const result = service.assertPublishablePrices('version-1', tx);

      await expect(result).rejects.toThrow(BadRequestError);
      await expect(result).rejects.toThrow('판매가가 0원 이하인 옵션이 2개 있습니다');
    });

    it('빼고도 남는 금액이 있으면 통과한다', async () => {
      const { service, tx } = await makeService({ variantIds: [VARIANT_A], savedRules: [base, offset(-1700)] });

      await expect(service.assertPublishablePrices('version-1', tx)).resolves.toBeUndefined();
    });

    it('판매 안 함 옵션은 0원이어도 보지 않는다', async () => {
      const { service, tx } = await makeService({
        variantIds: [VARIANT_A, VARIANT_B],
        inactiveVariantIds: [VARIANT_A, VARIANT_B],
        savedRules: [base, offset(-1800)],
      });

      await expect(service.assertPublishablePrices('version-1', tx)).resolves.toBeUndefined();
    });
  });

  it('with_option 룰의 옵션값을 가진 variant 가 없으면 거절한다', async () => {
    const { service, tx } = await makeService({ variantIds: [VARIANT_A, VARIANT_B], savedRules: [withOptionRule] });

    await expect(service.assertPublishablePrices('version-1', tx)).rejects.toThrow('판매가가 없는 옵션이 2개 있습니다');
  });
});
