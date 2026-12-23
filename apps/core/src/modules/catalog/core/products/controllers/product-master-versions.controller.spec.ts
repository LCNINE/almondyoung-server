import { ProductMasterVersionsController } from './product-master-versions.controller';

describe('ProductMasterVersionsController publish options', () => {
  it('forwards guarded bulk options and acknowledges the origin', async () => {
    const service = { publishVersion: jest.fn().mockResolvedValue(undefined) };
    const controller = new ProductMasterVersionsController(service as any, {} as any, {} as any);
    const dto = { origin: 'bulk_import' as const, expectedActiveVersionId: 'expected' };

    await expect(controller.publishVersion('master', 'draft', { userId: 'admin' }, dto)).resolves.toEqual({
      message: 'Version published successfully',
      origin: 'bulk_import',
    });
    expect(service.publishVersion).toHaveBeenCalledWith('draft', 'admin', undefined, dto);
  });

  it('keeps an empty-body publication compatible', async () => {
    const service = { publishVersion: jest.fn().mockResolvedValue(undefined) };
    const controller = new ProductMasterVersionsController(service as any, {} as any, {} as any);

    await expect(controller.publishVersion('master', 'draft', { userId: 'admin' })).resolves.toEqual({
      message: 'Version published successfully',
    });
    expect(service.publishVersion).toHaveBeenCalledWith('draft', 'admin', undefined, {});
  });
});

describe('ProductMasterVersionsController 작성자', () => {
  function makeController(status = 'draft') {
    const versions = {
      getVersionById: jest.fn().mockResolvedValue({ id: 'draft', status }),
      getVersionDetail: jest.fn().mockRejectedValue(new Error('stop after the update')),
      takeOverDraft: jest.fn().mockResolvedValue({ id: 'draft', draftOwnerId: 'me' }),
    };
    const masters = { updateVersion: jest.fn().mockResolvedValue({ id: 'draft' }) };
    const variants = {
      updateVariantInDraft: jest.fn().mockResolvedValue({ variantId: 'variant', cowed: false }),
      bulkUpdateVariantsInDraft: jest.fn().mockResolvedValue([]),
    };
    const controller: ProductMasterVersionsController = Reflect.construct(ProductMasterVersionsController, [
      versions,
      masters,
      variants,
    ]);

    return { controller, versions, masters, variants };
  }

  it('버전 수정은 고치는 사람을 넘겨 잠금 안에서 작성자를 보게 한다', async () => {
    const { controller, masters } = makeController();

    await expect(controller.updateVersion('master', 'draft', { name: 'B' }, { userId: 'me' })).rejects.toThrow(
      'stop after the update',
    );
    expect(masters.updateVersion).toHaveBeenCalledWith('draft', { name: 'B' }, 'me', undefined, { ownerOnly: true });
  });

  it('작성 중이 아닌 버전의 수정은 지금처럼 403 으로 거절한다', async () => {
    const { controller, masters } = makeController('active');

    await expect(controller.updateVersion('master', 'draft', { name: 'B' }, { userId: 'me' })).rejects.toThrow(
      'Only draft versions can be modified',
    );
    expect(masters.updateVersion).not.toHaveBeenCalled();
  });

  it('옵션 수정 두 주소도 고치는 사람을 넘긴다', async () => {
    const { controller, variants } = makeController();

    await controller.updateVariantInDraft('master', 'draft', 'variant', { status: 'inactive' }, { userId: 'me' });
    await controller.bulkUpdateVariantsInDraft(
      'master',
      'draft',
      { updates: [{ id: 'variant', status: 'inactive' }] },
      { userId: 'me' },
    );

    expect(variants.updateVariantInDraft).toHaveBeenCalledWith(
      'master',
      'draft',
      'variant',
      { status: 'inactive' },
      undefined,
      'me',
    );
    expect(variants.bulkUpdateVariantsInDraft).toHaveBeenCalledWith(
      'master',
      'draft',
      [{ id: 'variant', status: 'inactive' }],
      undefined,
      'me',
    );
  });

  it('이어받기는 화면에서 본 작성자와 요청한 사람을 넘긴다', async () => {
    const { controller, versions } = makeController();

    await expect(
      controller.takeOverDraft('master', 'draft', { expectedOwnerId: 'owner' }, { userId: 'me' }),
    ).resolves.toEqual({ id: 'draft', draftOwnerId: 'me' });
    expect(versions.takeOverDraft).toHaveBeenCalledWith('master', 'draft', 'me', 'owner');
  });
});
