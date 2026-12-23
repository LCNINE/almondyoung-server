import {
  auditLogs,
  fulfillmentOrderCreationBacklogs,
  fulfillmentOrderItems,
  manualOrderProductMatches,
  productMatchings,
  productSellableQuantityProjections,
  productSkuMappingItems,
  productVariantSkuLinks,
  salesOrderLines,
  salesVariantPolicies,
  skus,
} from '../../../inventory/schema/inventory.schema';
import { productVariantDigitalAssetLinks } from '../../../library/schema/library.schema';
import { printProductSpecs } from '../../../print-order/schema/print-order.schema';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productVariants } from '../../schema/catalog.schema';
import { removeOrphanVariantStock } from './remove-orphan-variant-stock';

const DRAFT_ONLY = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MATCHING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_MATCHING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Row = Record<string, unknown>;

function setup(references: Array<[unknown, Row[]]> = []) {
  const rows = new Map<unknown, Row[]>([
    [
      productMatchings,
      [
        { id: MATCHING, variantId: DRAFT_ONLY },
        { id: OTHER_MATCHING, variantId: OTHER },
      ],
    ],
    ...references,
  ]);
  const steps: string[] = [];
  const read: unknown[] = [];
  const deleted: unknown[] = [];
  const reading = () => ({
    from: (table: unknown) => ({
      where: async () => {
        read.push(table);

        return rows.get(table) ?? [];
      },
    }),
  });
  const fake = {
    execute: async () => {
      steps.push('lock');

      return [];
    },
    select: reading,
    selectDistinct: reading,
    delete: (table: unknown) => ({
      where: async () => {
        steps.push('delete');
        deleted.push(table);
      },
    }),
  };
  const tx: DbTransaction = Object.assign(Object.create(null), fake);

  return { tx, steps, read, deleted };
}

describe('드래프트에만 있던 옵션의 재고 연결 치우기', () => {
  it('어디에도 쓰이지 않으면 연결, 매칭, 판매 정책, 판매 가능 수량을 지우고 재고는 건드리지 않는다', async () => {
    const { tx, steps, deleted } = setup();

    await expect(removeOrphanVariantStock(tx, [DRAFT_ONLY, OTHER, DRAFT_ONLY])).resolves.toEqual([DRAFT_ONLY, OTHER]);
    expect(deleted).toEqual([
      productVariantSkuLinks,
      productMatchings,
      salesVariantPolicies,
      productSellableQuantityProjections,
    ]);
    expect(deleted).not.toContain(skus);
    expect(steps.slice(0, 2)).toEqual(['lock', 'lock']);
    expect(steps.indexOf('delete')).toBeGreaterThan(steps.lastIndexOf('lock'));
  });

  it('지우기 전에 옵션을 가리키는 곳을 모두 확인한다', async () => {
    const { tx, read } = setup();

    await removeOrphanVariantStock(tx, [DRAFT_ONLY]);

    expect(read).toEqual([
      productMatchings,
      productVariants,
      productMasterVariants,
      salesOrderLines,
      fulfillmentOrderItems,
      manualOrderProductMatches,
      productSkuMappingItems,
      productVariantDigitalAssetLinks,
      printProductSpecs,
      fulfillmentOrderCreationBacklogs,
      auditLogs,
    ]);
  });

  it.each([
    ['옵션이 아직 남아 있으면', productVariants, [{ variantId: DRAFT_ONLY }]],
    ['어느 상품의 버전이든 아직 쓰고 있으면', productMasterVariants, [{ variantId: DRAFT_ONLY }]],
    ['주문 줄이 가리키면', salesOrderLines, [{ variantId: DRAFT_ONLY }]],
    ['출고 줄이 가리키면', fulfillmentOrderItems, [{ variantId: DRAFT_ONLY }]],
    ['수기 주문 상품 맞춤이 가리키면', manualOrderProductMatches, [{ variantId: DRAFT_ONLY }]],
    ['옛 재고 매핑이 가리키면', productSkuMappingItems, [{ variantId: DRAFT_ONLY }]],
    ['다운로드 자산이 연결돼 있으면', productVariantDigitalAssetLinks, [{ variantId: DRAFT_ONLY }]],
    ['인쇄 사양이 있으면', printProductSpecs, [{ variantId: DRAFT_ONLY }]],
    ['출고를 기다리는 주문이 있으면', fulfillmentOrderCreationBacklogs, [{ waitingVariantIds: [DRAFT_ONLY] }]],
    ['매칭 변경 이력이 있으면', auditLogs, [{ matchingId: MATCHING }]],
  ])('%s 그 옵션은 그대로 둔다', async (_name, table, found) => {
    const { tx, deleted } = setup([[table, found]]);

    await expect(removeOrphanVariantStock(tx, [DRAFT_ONLY])).resolves.toEqual([]);
    expect(deleted).toEqual([]);
  });

  it('쓰이는 옵션만 남기고 나머지는 지운다', async () => {
    const { tx, deleted } = setup([[salesOrderLines, [{ variantId: DRAFT_ONLY }]]]);

    await expect(removeOrphanVariantStock(tx, [DRAFT_ONLY, OTHER])).resolves.toEqual([OTHER]);
    expect(deleted).toHaveLength(4);
  });

  it('후보가 없으면 아무것도 읽지 않는다', async () => {
    const { tx, steps, read } = setup();

    await expect(removeOrphanVariantStock(tx, [])).resolves.toEqual([]);
    expect(steps).toEqual([]);
    expect(read).toEqual([]);
  });
});
