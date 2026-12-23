import { groupStockSummaries, GroupStockSummaryRow } from './group-stock-summaries';
import { skuWarehouseKey } from './incoming-stock';

function row(overrides: Partial<GroupStockSummaryRow> = {}): GroupStockSummaryRow {
  return {
    groupId: 'group-1',
    groupName: 'Product',
    groupCode: 'PRODUCT',
    skuId: 'sku-1',
    skuName: 'Option A',
    skuCode: 'A',
    warehouseId: 'warehouse-1',
    warehouseName: 'Warehouse',
    shelfPosition: null,
    stockType: 'physical',
    onHandQty: 2,
    defectiveQty: 1,
    inTransferQty: 3,
    returnedQty: 4,
    availableQuantity: 1,
    unshippedQuantity: 12,
    safetyStock: 2,
    skuCreatedAt: new Date('2026-03-01T00:00:00Z'),
    ...overrides,
  };
}

describe('groupStockSummaries', () => {
  it('keeps every SKU × warehouse row in each group and preserves database ordering', () => {
    const result = groupStockSummaries([
      row({ groupId: 'urgent', groupName: 'Z product' }),
      row({ groupId: 'other', groupName: 'A product' }),
      row({ groupId: 'urgent', skuId: 'sku-2', skuName: 'Option B', unshippedQuantity: 0 }),
      row({ groupId: 'urgent', warehouseId: 'warehouse-2' }),
    ]);

    expect(result.map((group) => group.groupId)).toEqual(['urgent', 'other']);
    expect(result[0].skus.map((sku) => [sku.skuId, sku.warehouseId])).toEqual([
      ['sku-1', 'warehouse-1'],
      ['sku-2', 'warehouse-1'],
      ['sku-1', 'warehouse-2'],
    ]);
    expect(result[0].imageFileId).toBeNull();
  });

  it('separates ungrouped SKUs even when names match and a SKU id equals a group id', () => {
    const result = groupStockSummaries([
      row({ groupId: null, skuId: 'group-1', skuName: 'Same name' }),
      row({ groupId: null, skuId: 'sku-2', skuName: 'Same name' }),
      row(),
      row({ groupId: null, skuId: 'group-1', warehouseId: 'warehouse-2', skuName: 'Same name' }),
    ]);

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ groupId: null, groupName: 'Same name', groupCode: null });
    expect(result[0].skus).toHaveLength(2);
  });

  it('counts shortage against on-hand stock only, current quantity over all physical states, safety against available', () => {
    const [group] = groupStockSummaries([row({ shelfPosition: 'A-01' })]);

    expect(group.skus[0]).toMatchObject({
      currentQuantity: 10,
      availableQuantity: 1,
      unshippedQuantity: 12,
      shortageQuantity: 10,
      safetyStock: 2,
      belowSafetyStock: true,
      shelfPosition: 'A-01',
    });
  });

  it('keeps the usual shelf apart from the shelf that holds stock', () => {
    const rows = [
      row({ shelfPosition: 'A-01-01' }),
      row({ warehouseId: 'warehouse-2', shelfPosition: 'A-01-01' }),
      row({ skuId: 'sku-2', shelfPosition: 'A-01-01' }),
    ];
    const [group] = groupStockSummaries(rows, new Map(), new Map(), new Map(), {
      usualShelfBySkuWarehouse: new Map([
        [skuWarehouseKey('sku-1', 'warehouse-1'), { id: 'shelf', code: 'Z-02-09', canRemember: false }],
        [skuWarehouseKey('sku-1', 'warehouse-2'), { id: null, code: '옛 창고', canRemember: true }],
      ]),
    });

    expect(
      group.skus.map((sku) => [sku.shelfPosition, sku.usualShelfId, sku.usualShelfCode, sku.canRememberUsual]),
    ).toEqual([
      ['A-01-01', 'shelf', 'Z-02-09', false],
      ['A-01-01', null, '옛 창고', true],
      ['A-01-01', null, null, false],
    ]);
  });

  it.each([
    { safetyStock: null, availableQuantity: -1, belowSafetyStock: false },
    { safetyStock: 0, availableQuantity: 0, belowSafetyStock: false },
    { safetyStock: 0, availableQuantity: -1, belowSafetyStock: true },
    { safetyStock: 2, availableQuantity: 2, belowSafetyStock: false },
  ])('handles safety boundary $safetyStock / $availableQuantity', (input) => {
    const [group] = groupStockSummaries([row({ ...input, unshippedQuantity: 3, onHandQty: 3 })]);

    expect(group.skus[0].belowSafetyStock).toBe(input.belowSafetyStock);
    expect(group.skus[0].shortageQuantity).toBe(0);
  });

  it('takes the group image from the first SKU row that has a matched product image', () => {
    const [group] = groupStockSummaries(
      [row({ skuId: 'no-image' }), row({ skuId: 'with-image' }), row({ skuId: 'later' })],
      new Map([
        ['with-image', { fileId: 'file-1', masterId: 'master-1' }],
        ['later', { fileId: 'file-2', masterId: 'master-2' }],
      ]),
    );

    expect(group.imageFileId).toBe('file-1');
    expect(group.masterId).toBe('master-1');
  });

  it('takes the product link from the same product as the image', () => {
    const [group] = groupStockSummaries(
      [row({ skuId: 'no-image' }), row({ skuId: 'with-image' })],
      new Map([
        ['no-image', { fileId: null, masterId: 'master-no-image' }],
        ['with-image', { fileId: 'file-1', masterId: 'master-with-image' }],
      ]),
    );

    expect(group.imageFileId).toBe('file-1');
    expect(group.masterId).toBe('master-with-image');
  });

  it('puts sales variants, stock type and barcodes on every warehouse row of the SKU', () => {
    const [group] = groupStockSummaries(
      [row({ stockType: 'infinite' }), row({ warehouseId: 'warehouse-2' }), row({ skuId: 'bare' })],
      new Map(),
      new Map([['sku-1', ['variant-1', 'variant-2']]]),
      new Map([['sku-1', ['Z9', 'A1']]]),
    );

    expect(group.skus.map((sku) => [sku.variantIds, sku.stockType, sku.barcodes])).toEqual([
      [['variant-1', 'variant-2'], 'infinite', ['Z9', 'A1']],
      [['variant-1', 'variant-2'], 'physical', ['Z9', 'A1']],
      [[], 'physical', []],
    ]);
  });

  it('uses the earliest option creation time as the group registration time', () => {
    const [group] = groupStockSummaries([
      row({ skuId: 'sku-a', skuCreatedAt: new Date('2026-03-02T00:00:00Z') }),
      row({ skuId: 'sku-b', skuCreatedAt: new Date('2026-03-01T00:00:00Z') }),
    ]);

    expect(group.registeredAt).toBe('2026-03-01T00:00:00.000Z');
  });

  it('puts prices on each option and the supplier on the group, with null when unknown', () => {
    const [group, alone] = groupStockSummaries(
      [row(), row({ skuId: 'sku-2' }), row({ groupId: null, skuId: 'sku-3' })],
      new Map(),
      new Map(),
      new Map(),
      {
        unitPriceBySku: new Map([['sku-1', 1500]]),
        unitCostBySku: new Map([['sku-1', 900]]),
        supplierNameByGroup: new Map([['group:group-1', '미곤유통']]),
      },
    );

    expect(group.skus.map((sku) => [sku.unitPrice, sku.unitCost])).toEqual([
      [1500, 900],
      [null, null],
    ]);
    expect(group.supplierName).toBe('미곤유통');
    expect(alone.supplierName).toBeNull();
  });

  it('puts incoming stock on the matching SKU and warehouse row only', () => {
    const incoming = { incomingDate: '2026-12-24', incomingApproximate: true, incomingQuantity: 300 };
    const [group] = groupStockSummaries([row(), row({ warehouseId: 'warehouse-2' })], new Map(), new Map(), new Map(), {
      incomingBySkuWarehouse: new Map([[skuWarehouseKey('sku-1', 'warehouse-1'), incoming]]),
    });

    expect(group.skus[0]).toMatchObject(incoming);
    expect(group.skus[1]).toMatchObject({ incomingDate: null, incomingApproximate: false, incomingQuantity: 0 });
  });

  it('returns no groups for an empty page', () => {
    expect(groupStockSummaries([])).toEqual([]);
  });
});
