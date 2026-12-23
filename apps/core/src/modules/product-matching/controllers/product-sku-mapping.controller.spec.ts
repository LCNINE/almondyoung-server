import { ConflictError } from '@app/shared';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NewSkuPermissionGuard } from '../guards/new-sku-permission.guard';
import { ProductSkuMappingService } from '../services/product-sku-mapping.service';
import { ProductSkuMappingController } from './product-sku-mapping.controller';

describe('ProductSkuMappingController', () => {
  it('passes variant batch request IDs to the service', async () => {
    const response = { data: [] };
    const service = {
      getVariantMatchingBatch: jest.fn().mockResolvedValue(response),
    };
    const controller = new ProductSkuMappingController(service as never);
    const variantIds = ['11111111-1111-1111-1111-111111111111'];

    await expect(controller.getVariantMatchingBatch({ variantIds })).resolves.toBe(response);
    expect(service.getVariantMatchingBatch).toHaveBeenCalledWith(variantIds);
  });

  it('preserves service BadRequestException for invalid batch input', async () => {
    const error = new BadRequestException('variantIds must not exceed 500 items');
    const service = {
      getVariantMatchingBatch: jest.fn().mockRejectedValue(error),
    };
    const controller = new ProductSkuMappingController(service as never);

    await expect(controller.getVariantMatchingBatch({ variantIds: [] })).rejects.toBe(error);
  });

  it('preserves service NotFoundException when saving stock policy for a missing variant', async () => {
    const error = new NotFoundException('Variant not found');
    const service = {
      updateVariantStockPolicy: jest.fn().mockRejectedValue(error),
    };
    const controller = new ProductSkuMappingController(service as never);

    await expect(controller.updateVariantStockPolicy('variant-1', { preStockSellable: false })).rejects.toBe(error);
  });

  it('passes bulk upsert errors through without rewrapping them', async () => {
    const error = new ConflictError('이미 재고가 연결된 옵션이 있습니다');
    const service = {
      upsertMany: jest.fn().mockRejectedValue(error),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [ProductSkuMappingController],
      providers: [{ provide: ProductSkuMappingService, useValue: service }],
    })
      .overrideGuard(NewSkuPermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const controller = moduleRef.get(ProductSkuMappingController);

    await expect(controller.upsertMany({ items: [] }, { userId: 'me' })).rejects.toBe(error);
    expect(service.upsertMany).toHaveBeenCalledWith({ items: [] }, undefined, 'me');
  });
});
