jest.mock('./product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));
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

import { ProductMastersService } from './product-masters.service';
import { diffFields, recordProductAudit } from './product-audit-log';
import { lockProductMasters } from './product-master-lock';
import {
  productMasterPurchaseConstraints,
  productMasters,
  productMasterVersions,
  productPurchaseConstraints,
} from '../../../schema/catalog.schema';

describe('ProductMastersService Medusa projection outbox events', () => {
  function makeService() {
    const productPublisher = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const productSellableQuantity = {
      recalculateAndPublishForMaster: jest.fn().mockResolvedValue([]),
    };

    const service = new ProductMastersService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productPublisher as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      productSellableQuantity as any,
      { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } as never,
    );

    return { service, productPublisher, productSellableQuantity };
  }

  it('passes the delete transaction to the ProductMasterDeleted outbox enqueue', async () => {
    const { service } = makeService();
    const tx: any = {
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () =>
              table === productMasterVersions ? [{ id: 'version-1', masterId: 'master-1', status: 'active' }] : [],
          }),
        }),
      })),
      update: jest.fn(() => ({
        set: () => ({
          where: () => ({
            returning: () => [{ id: 'master-1', deletedAt: new Date('2026-06-07T00:00:00.000Z') }],
          }),
        }),
      })),
    };
    tx.select.mockImplementation(() => ({
      from: (table: unknown) => ({
        where: () => {
          const rows =
            table === productMasters
              ? [{ id: 'master-1', deletedAt: null }]
              : [{ id: 'version-1', masterId: 'master-1', status: 'active' }];
          return {
            limit: () => rows,
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(resolve(rows)),
          };
        },
      }),
    }));
    (service as any)._emitMasterDeletedEvent = jest.fn().mockResolvedValue(undefined);

    await service.deleteMaster('master-1', 'user-1', tx);

    expect((service as any)._emitMasterDeletedEvent).toHaveBeenCalledWith('master-1', tx);
  });

  it('enqueues ProductMasterDeleted through the transactional outbox and does not publish directly to Kafka', async () => {
    const { service, productPublisher } = makeService();
    const tx = {} as any;

    await (service as any)._emitMasterDeletedEvent('master-1', tx);

    // 토픽·aggregateType 은 계약에서 도출되므로 호출부에 없다 (ADR-0029 §5)
    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ProductMasterDeleted',
        aggregateId: 'master-1',
        payload: expect.objectContaining({
          masterId: 'master-1',
        }),
      }),
      tx,
    );
    expect(productPublisher.publishEvent).not.toHaveBeenCalled();
  });
});

describe('ProductMastersService hardDelete purchase constraint cleanup', () => {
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
    const productSellableQuantity = {
      recalculateAndPublishForMaster: jest.fn().mockResolvedValue([]),
    };

    return new ProductMastersService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productPublisher as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      productSellableQuantity as any,
      { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } as never,
    );
  }

  function makeHardDeleteTx(input: {
    versions: VersionRow[];
    purchaseConstraints: PurchaseConstraintRow[];
    purchaseConstraintMappings: PurchaseConstraintMappingRow[];
  }) {
    const state = {
      versions: [...input.versions],
      purchaseConstraints: [...input.purchaseConstraints],
      purchaseConstraintMappings: [...input.purchaseConstraintMappings],
    };

    const rowsForTable = (table: unknown) => {
      if (table === productMasterVersions) return state.versions;
      if (table === productPurchaseConstraints) return state.purchaseConstraints;
      if (table === productMasterPurchaseConstraints) return state.purchaseConstraintMappings;
      return [];
    };

    const columnToRowKey: Record<string, string> = {
      id: 'id',
      master_id: 'masterId',
      version_id: 'versionId',
      purchase_constraint_id: 'purchaseConstraintId',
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

    return {
      state,
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: jest.fn((table: unknown) => ({
          where: jest.fn((condition: unknown) =>
            projectRows(
              rowsForTable(table).filter((row) => matchesWhere(row, condition)),
              selection,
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

  it('deletes an unshared purchase constraint row after permanently deleting its version', async () => {
    const service = makeService();
    const tx = makeHardDeleteTx({
      versions: [{ id: 'version-id', masterId: 'master-id', status: 'draft' }],
      purchaseConstraints: [{ id: 'constraint-id', requiresMembership: true, lifetimeQuantityLimit: 3 }],
      purchaseConstraintMappings: [
        {
          id: 'mapping-id',
          masterId: 'master-id',
          versionId: 'version-id',
          purchaseConstraintId: 'constraint-id',
        },
      ],
    });
    (service as any).logAudit = jest.fn().mockResolvedValue(undefined);

    await service.hardDelete('version-id', 'user-id', tx as any);

    expect(tx.state.purchaseConstraintMappings).toEqual([]);
    expect(tx.state.purchaseConstraints).toEqual([]);
  });
});

describe('ProductMastersService.createMaster ownership', () => {
  function makeService() {
    const productPublisher = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const productSellableQuantity = {
      recalculateAndPublishForMaster: jest.fn().mockResolvedValue([]),
    };

    const service = new ProductMastersService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productPublisher as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      productSellableQuantity as any,
      productMatching as never,
    );

    return { service, productPublisher, productSellableQuantity, productMatching };
  }

  const productMatching = { handleVariantCreated: jest.fn() };

  beforeEach(() => {
    productMatching.handleVariantCreated.mockReset().mockResolvedValue(undefined);
  });

  it('records the creating user as draft owner and creator on the initial version', async () => {
    const { service } = makeService();
    const insertedValues: any[] = [];
    const tx: any = {
      insert: jest.fn(() => ({
        values: (v: any) => {
          insertedValues.push(v);
          return { returning: () => [{ id: v.id ?? 'generated-id', ...v }] };
        },
      })),
    };
    await service.createMaster('user-123', tx);

    const versionValues = insertedValues.find((v) => v.status === 'draft' && 'masterId' in v);
    expect(versionValues.draftOwnerId).toBe('user-123');
    expect(versionValues.createdBy).toBe('user-123');

    const masterValues = insertedValues.find((v) => 'id' in v && !('masterId' in v) && !('variantName' in v));
    expect(masterValues.createdBy).toBe('user-123');

    expect(recordProductAudit).toHaveBeenCalledWith(tx, {
      masterId: masterValues.id,
      versionId: versionValues.id,
      action: 'created',
      userId: 'user-123',
    });
  });

  // core 는 직접 발행하지 않는다 — outbox 행의 DB 가 봉투의 테넌트를 정하고, 롤백되면 이벤트도 사라진다.
  // 소비자(medusa·search 등) 입장에서 토픽(PRODUCT_STREAM)·payload 는 그대로다.
  it('ProductVariantCreated 를 같은 트랜잭션의 outbox 로 낸다 — 브로커로 직접 보내지 않는다', async () => {
    const { service, productPublisher } = makeService();
    const tx: any = {
      insert: jest.fn(() => ({
        values: (v: any) => ({ returning: () => [{ id: v.id ?? 'variant-1', ...v }] }),
      })),
    };

    const version = await service.createMaster('user-123', tx);

    expect(productPublisher.publishEvent).not.toHaveBeenCalled();
    expect(productPublisher.enqueue).toHaveBeenCalledTimes(1);
    expect(productPublisher.enqueue).toHaveBeenCalledWith(
      {
        eventType: 'ProductVariantCreated',
        aggregateId: version.masterId,
        payload: {
          masterId: version.masterId,
          versionId: version.id,
          productName: undefined,
          variantId: 'variant-1',
          variantName: null,
          isDefault: true,
          status: 'active',
          inventoryManagement: true,
          preStockSellable: false,
          alwaysSellableZeroStock: false,
          createdAt: expect.any(String),
        },
      },
      tx,
    );
  });

  it('기본 variant 의 매칭을 상품 생성 트랜잭션의 savepoint 안에서 만든다', async () => {
    const { service } = makeService();
    const savepoint = { name: 'savepoint' };
    const tx: any = {
      insert: jest.fn(() => ({
        values: (v: any) => ({ returning: () => [{ id: v.id ?? 'variant-1', ...v }] }),
      })),
      transaction: jest.fn((fn: (sp: unknown) => Promise<unknown>) => fn(savepoint)),
    };

    await service.createMaster('user-123', tx);

    expect(tx.transaction).toHaveBeenCalledTimes(1);
    expect(productMatching.handleVariantCreated).toHaveBeenCalledWith(
      expect.objectContaining({ variantId: 'variant-1' }),
      savepoint,
    );
  });

  it('매칭 생성이 실패해도 savepoint 만 되돌리고 상품 생성은 이어간다', async () => {
    const { service } = makeService();
    productMatching.handleVariantCreated.mockRejectedValue(new Error('matching failed'));
    const tx: any = {
      insert: jest.fn(() => ({
        values: (v: any) => ({ returning: () => [{ id: v.id ?? 'variant-1', ...v }] }),
      })),
      transaction: jest.fn((fn: (sp: unknown) => Promise<unknown>) => fn({})),
    };

    await expect(service.createMaster('user-123', tx)).resolves.toMatchObject({ status: 'draft' });
  });
});

describe('ProductMastersService.hardDelete 잠금', () => {
  it('상품 잠금을 잡은 뒤 버전을 다시 읽고, 그사이 지워졌으면 아무것도 지우지 않는다', async () => {
    const service: ProductMastersService = Reflect.construct(ProductMastersService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
    ]);
    const order: string[] = [];
    const reads = [[{ masterId: 'm1' }], []];
    const tx = {
      select: jest.fn(() => ({
        from: () => ({
          where: async () => {
            order.push('read');

            return reads.shift() ?? [];
          },
        }),
      })),
      delete: jest.fn(),
    };
    jest.mocked(lockProductMasters).mockImplementationOnce(async () => void order.push('lockMaster'));

    await expect(service.hardDelete('v1', 'user', Object.assign(Object.create(null), tx))).rejects.toThrow(
      'Product with ID v1 not found',
    );

    expect(order).toEqual(['read', 'lockMaster', 'read']);
    expect(lockProductMasters).toHaveBeenCalledWith(expect.anything(), ['m1']);
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('잠금을 기다리는 사이 상태가 바뀌었으면(판매 시작 등) 지우지 않고 409 로 답한다', async () => {
    const service: ProductMastersService = Reflect.construct(ProductMastersService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
    ]);
    const reads = [[{ masterId: 'm1', status: 'draft' }], [{ id: 'v1', masterId: 'm1', status: 'active' }]];
    const tx = {
      select: jest.fn(() => ({ from: () => ({ where: async () => reads.shift() ?? [] }) })),
      delete: jest.fn(),
      insert: jest.fn(),
    };

    await expect(service.hardDelete('v1', 'user', Object.assign(Object.create(null), tx))).rejects.toThrow(
      '그사이 버전의 상태가 바뀌어 지우지 않았습니다',
    );

    expect(tx.delete).not.toHaveBeenCalled();
    expect(recordProductAudit).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'hard_deleted', versionId: 'v1' }),
    );
  });
});

describe('ProductMastersService.updateVersion 잠금', () => {
  it('발행과 같은 상품 잠금을 잡은 뒤 상태를 다시 읽고, 그사이 발행됐으면 기존 문구로 거절한다', async () => {
    const service: ProductMastersService = Reflect.construct(ProductMastersService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
    ]);
    const tx = { update: jest.fn() };
    const read = jest
      .spyOn(service, 'getVersionById')
      .mockResolvedValueOnce(Object.assign(Object.create(null), { id: 'v1', masterId: 'm1', status: 'draft' }))
      .mockResolvedValueOnce(Object.assign(Object.create(null), { id: 'v1', masterId: 'm1', status: 'active' }));

    await expect(
      service.updateVersion('v1', { name: 'B' }, 'user-1', Object.assign(Object.create(null), tx)),
    ).rejects.toThrow('Only draft versions can be modified');

    expect(lockProductMasters).toHaveBeenCalledWith(expect.anything(), ['m1']);
    expect(read).toHaveBeenCalledTimes(2);
    expect(tx.update).not.toHaveBeenCalled();
  });
});

describe('ProductMastersService.updateVersion 작성자', () => {
  function prepare(draftOwnerId: string | null) {
    const service: ProductMastersService = Reflect.construct(ProductMastersService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
    ]);
    const tx = {
      update: jest.fn(() => ({ set: () => ({ where: () => ({ returning: () => [{ id: 'v1', masterId: 'm1' }] }) }) })),
    };
    jest
      .spyOn(service, 'getVersionById')
      .mockResolvedValue(
        Object.assign(Object.create(null), { id: 'v1', masterId: 'm1', status: 'draft', draftOwnerId }),
      );

    const update = (userId: string, options?: { ownerOnly?: boolean }) =>
      service.updateVersion('v1', { name: 'B' }, userId, Object.assign(Object.create(null), tx), options);

    return { update, tx };
  }

  it('화면에서 온 수정은 잠금 안에서 작성자를 보고, 다른 직원의 것이면 쓰지 않고 거절한다', async () => {
    const { update, tx } = prepare('owner');

    await expect(update('other', { ownerOnly: true })).rejects.toMatchObject({
      message: '다른 직원이 작성하던 상품입니다. 이어서 작성하기를 누른 뒤 고쳐 주세요.',
    });
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('일괄 등록과 내부 작업은 작성자를 따지지 않는다', async () => {
    const { update, tx } = prepare('owner');

    await update('uploader');

    expect(tx.update).toHaveBeenCalled();
  });

  it('작성자 본인과 작성자 없는 드래프트는 그대로 고친다', async () => {
    const mine = prepare('owner');
    const ownerless = prepare(null);

    await mine.update('owner', { ownerOnly: true });
    await ownerless.update('other', { ownerOnly: true });

    expect(mine.tx.update).toHaveBeenCalled();
    expect(ownerless.tx.update).toHaveBeenCalled();
  });
});

describe('ProductMastersService.updateVersion 감사 기록', () => {
  it('버전 칼럼과 별도 테이블 관계를 수정 전후 실제 값으로 남긴다', async () => {
    const service = new ProductMastersService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const tx: any = {
      update: () => ({ set: () => ({ where: () => ({ returning: () => [{ id: 'v1', masterId: 'm1' }] }) }) }),
      delete: () => ({ where: jest.fn() }),
    };
    jest
      .spyOn(service, 'getVersionById')
      .mockResolvedValue({ id: 'v1', masterId: 'm1', status: 'draft', name: 'A' } as any);
    jest.spyOn(service as any, '_linkCategories').mockResolvedValue(undefined);
    jest
      .spyOn(service as any, '_loadAuditedRelations')
      .mockResolvedValueOnce({ categoryIds: ['c1'], thumbnailFileId: 'f1' })
      .mockResolvedValueOnce({ categoryIds: ['c2'], thumbnailFileId: 'f1' });

    await service.updateVersion('v1', { name: 'B', categoryIds: ['c2'] }, 'user-1', tx);

    expect(recordProductAudit).toHaveBeenCalledWith(tx, {
      masterId: 'm1',
      versionId: 'v1',
      action: 'updated',
      userId: 'user-1',
      changes: {
        name: { old: 'A', new: 'B' },
        categoryIds: { old: ['c1'], new: ['c2'] },
      },
    });
  });

  it('옵션의 표시 속성(색상코드 등)만 바뀌어도 변경으로 잡는다', async () => {
    const service = new ProductMastersService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const rows = { orderBy: () => [], then: (resolve: (v: unknown[]) => unknown) => resolve([]) };
    const tx: any = { select: () => ({ from: () => ({ where: () => rows }) }) };
    const group = (colorCode: string) => [
      {
        optionGroupId: 'g1',
        displayName: '색상',
        description: null,
        sortOrder: 0,
        values: [{ optionValueId: 'o1', displayName: '빨강', colorCode, imageUrl: null, sortOrder: 0 }],
      },
    ];
    jest
      .spyOn(service as any, '_getVersionOptionGroupsWithDisplays')
      .mockResolvedValueOnce(group('#ff0000'))
      .mockResolvedValueOnce(group('#ee0000'));

    const before = await (service as any)._loadAuditedRelations('m1', 'v1', tx);
    const after = await (service as any)._loadAuditedRelations('m1', 'v1', tx);

    expect(Object.keys(diffFields(before, after))).toEqual(['options']);
  });
});
