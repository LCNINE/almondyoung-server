import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OutboundPreparationQueryDto, OutboundPreparationSearchDto } from '../dto/outbound-preparation.dto';
import { createCheckpointsForTesting, PermissionCheckpoints, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { BadRequestException, ParseUUIDPipe, UnauthorizedException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OutboundPreparationController } from './outbound-preparation.controller';
import { OutboundPreparationManager } from './outbound-preparation.manager';
import { OutboundPreparationReader } from './outbound-preparation.reader';
import { OutboundPreparationService } from './outbound-preparation.service';

describe('OutboundPreparationController', () => {
  const issueWaybills = jest.fn().mockResolvedValue([]);
  const planMany = jest.fn().mockResolvedValue({ succeeded: ['s1'], failed: [] });
  const addManyToBatch = jest.fn().mockResolvedValue({ succeeded: ['s1'], failed: [] });
  const splitManyUnreserved = jest.fn().mockResolvedValue({ succeeded: ['s1'], failed: [] });
  const summarize = jest.fn().mockResolvedValue({ warehouseId: 'w1', buckets: [], awaitingMatchingCount: 0 });
  let controller: OutboundPreparationController;
  const checkpoints = createCheckpointsForTesting({
    packer: ['fulfillment.recipient.read'],
    agent: ['customer.pii.read'],
    viewer: ['fulfillment.shipment.read'],
  });

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      controllers: [OutboundPreparationController],
      providers: [
        OutboundPreparationService,
        {
          provide: OutboundPreparationManager,
          useValue: { planMany, addManyToBatch, splitManyUnreserved, issueWaybills },
        },
        { provide: OutboundPreparationReader, useValue: { summarize } },
        {
          provide: PermissionCheckpoints,
          useValue: checkpoints,
        },
      ],
    }).compile();

    controller = module.get(OutboundPreparationController);
  });

  it.each([{ userId: 'u1' }, { id: 'u1' }, { sub: 'u1' }])(
    'delegates through the service with actor %j',
    async (user) => {
      await expect(
        controller.planMany({ shipmentIds: ['s1'] }, 'k', { ...user, roles: ['warehouse'] }),
      ).resolves.toEqual({
        succeeded: ['s1'],
        failed: [],
      });
      expect(planMany).toHaveBeenCalledWith(['s1'], 'k', { id: 'u1', roles: ['warehouse'] });
    },
  );

  it.each([undefined, '', '   '])('rejects a missing or blank key before delegation: %p', (key) => {
    expect(() => controller.planMany({ shipmentIds: ['s1'] }, key, { userId: 'u1' })).toThrow(BadRequestException);
    expect(planMany).not.toHaveBeenCalled();
  });

  it('rejects an absent actor', () => {
    expect(() => controller.planMany({ shipmentIds: ['s1'] }, 'k', undefined)).toThrow(UnauthorizedException);
    expect(planMany).not.toHaveBeenCalled();
  });

  it('declares the POST route and warehouse permission', () => {
    const method = OutboundPreparationController.prototype.planMany;

    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('outbound-preparation/plans');
    expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['fulfillment.warehouse.operate']);
  });

  it('delegates the waybill route with the existing issue permission', async () => {
    await expect(controller.issueWaybills({ shipmentIds: ['s1'] }, 'k', { id: 'u1' })).resolves.toEqual([]);
    expect(issueWaybills).toHaveBeenCalledWith(['s1'], 'k', { id: 'u1', roles: [] });

    const method = OutboundPreparationController.prototype.issueWaybills;

    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('outbound-preparation/waybills');
    expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['fulfillment.warehouse.operate']);
  });

  it.each([undefined, '', '   '])('rejects a blank waybill key: %p', (key) => {
    expect(() => controller.issueWaybills({ shipmentIds: ['s1'] }, key, { id: 'u1' })).toThrow(BadRequestException);
    expect(issueWaybills).not.toHaveBeenCalled();
  });

  it('rejects waybill issuance without an actor', () => {
    expect(() => controller.issueWaybills({ shipmentIds: ['s1'] }, 'k', undefined)).toThrow(UnauthorizedException);
    expect(issueWaybills).not.toHaveBeenCalled();
  });

  it.each([
    ['packer', true],
    ['agent', true],
    ['viewer', false],
  ])('검색어는 본문으로 받고, %s 역할의 받는 분 검색 가능 여부는 %s 다', async (role, searchesRecipient) => {
    await controller.search({ warehouseId: 'w1', keyword: '가나', kind: 'general' }, { userId: 'u1', roles: [role] });

    expect(summarize).toHaveBeenCalledWith(
      'w1',
      expect.objectContaining({ kind: 'general', search: { keyword: '가나', searchesRecipient } }),
      undefined,
    );
    expect(Reflect.getMetadata(PATH_METADATA, controller.search)).toBe('outbound-preparation/search');
    expect(Reflect.getMetadata(METHOD_METADATA, controller.search)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, controller.search)).toEqual(['fulfillment.shipment.read']);
  });

  it('받는 분을 볼 수 있는 사람의 검색을 권한 거절로 기록하지 않는다', async () => {
    const check = jest.spyOn(checkpoints, 'check');

    await controller.search({ warehouseId: 'w1', keyword: '가나' }, { userId: 'u1', roles: ['packer'] });

    expect(check.mock.results.map(({ value }) => value)).toEqual([true]);
    check.mockRestore();
  });

  it.each([
    [{ keyword: ' 가나 ', channels: ['naver'], holders: ['own'], offset: 200, bucket: 'ready' }, true],
    [{ keyword: '   ' }, false],
    [{}, false],
    [{ keyword: '가'.repeat(101) }, false],
  ])('검색 본문 %j 의 통과 여부는 %s 다', async (body, ok) => {
    const dto = plainToInstance(OutboundPreparationSearchDto, {
      warehouseId: '6b0f1c0e-8a53-4b5e-9d0b-2f8d3f1f4a10',
      ...body,
    });

    expect((await validate(dto)).length === 0).toBe(ok);
    if (ok) expect(dto.keyword).toBe('가나');
  });

  it('preserves summary delegation', async () => {
    await expect(controller.summarize({ warehouseId: 'w1' })).resolves.toEqual({
      warehouseId: 'w1',
      buckets: [],
      awaitingMatchingCount: 0,
    });
    expect(summarize).toHaveBeenCalledWith('w1', { bucket: undefined, offset: undefined }, undefined);
  });

  it('delegates bucket pagination through the existing read permission', async () => {
    await controller.summarize({ warehouseId: 'w1', bucket: 'ready', offset: 200 });

    expect(summarize).toHaveBeenCalledWith('w1', { bucket: 'ready', offset: 200 }, undefined);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, controller.summarize)).toEqual(['fulfillment.shipment.read']);
  });

  it('passes the order date range and channels to the reader', async () => {
    await controller.summarize({
      warehouseId: 'w1',
      orderedFrom: '2026-09-08',
      orderedTo: '2026-12-08',
      channels: ['naver', 'coupang'],
    });

    expect(summarize).toHaveBeenCalledWith(
      'w1',
      expect.objectContaining({ orderedFrom: '2026-09-08', orderedTo: '2026-12-08', channels: ['naver', 'coupang'] }),
      undefined,
    );
  });

  it.each([
    [{ orderedFrom: '2026-09-08', orderedTo: '2026-12-08' }, true],
    [{ orderedFrom: '2026-9-8' }, false],
    [{ orderedTo: '20261208' }, false],
    [{ orderedFrom: '2026-13-01' }, false],
    [{ orderedTo: '2026-02-31' }, false],
    [{ orderedFrom: '2028-02-29' }, true],
    [{ channels: 'medusa,naver,coupang,3pl' }, true],
    [{ channels: 'naver,unknown' }, false],
    [{ kind: 'general' }, true],
    [{ kind: 'apart' }, true],
    [{ kind: 'other' }, false],
  ])('validates search conditions %j', async (conditions, valid) => {
    const query = plainToInstance(OutboundPreparationQueryDto, {
      warehouseId: '11111111-1111-4111-8111-111111111111',
      ...conditions,
    });

    expect((await validate(query)).length === 0).toBe(valid);
  });

  it.each([
    [{ bucket: 'ready', offset: '200' }, true],
    [{ bucket: 'invalid', offset: '200' }, false],
    [{ bucket: 'ready', offset: '-1' }, false],
    [{ bucket: 'ready', offset: '1.5' }, false],
    [{ bucket: 'ready', offset: 'NaN' }, false],
  ])('validates pagination query %j', async (page, valid) => {
    const query = plainToInstance(OutboundPreparationQueryDto, {
      warehouseId: '11111111-1111-4111-8111-111111111111',
      ...page,
    });

    expect((await validate(query)).length === 0).toBe(valid);
  });

  describe.each([
    { method: 'addManyToBatch', path: 'outbound-preparation/batches/:batchId/shipments' },
    { method: 'splitManyUnreserved', path: 'outbound-preparation/unreserved-splits' },
  ])('$method', ({ method, path }) => {
    function invoke(key: string | undefined, user: Parameters<OutboundPreparationController['planMany']>[2]) {
      if (method === 'addManyToBatch') {
        return controller.addManyToBatch('b1', { shipmentIds: ['s1'] }, key, user);
      }

      return controller.splitManyUnreserved({ shipmentIds: ['s1'] }, key, user);
    }

    it.each([{ userId: 'u1' }, { id: 'u1' }, { sub: 'u1' }])('delegates with actor %j', async (user) => {
      await expect(invoke('k', { ...user, roles: ['warehouse'] })).resolves.toEqual({ succeeded: ['s1'], failed: [] });

      if (method === 'addManyToBatch') {
        expect(addManyToBatch).toHaveBeenCalledWith('b1', ['s1'], 'k', { id: 'u1', roles: ['warehouse'] });
      } else {
        expect(splitManyUnreserved).toHaveBeenCalledWith(['s1'], 'k', { id: 'u1', roles: ['warehouse'] });
      }
    });

    it.each([undefined, '', '   '])('rejects a missing or blank key: %p', (key) => {
      expect(() => invoke(key, { userId: 'u1' })).toThrow(BadRequestException);
      expect(addManyToBatch).not.toHaveBeenCalled();
      expect(splitManyUnreserved).not.toHaveBeenCalled();
    });

    it('rejects an absent actor', () => {
      expect(() => invoke('k', undefined)).toThrow(UnauthorizedException);
      expect(addManyToBatch).not.toHaveBeenCalled();
      expect(splitManyUnreserved).not.toHaveBeenCalled();
    });

    it('declares the POST route and warehouse permission', () => {
      const handler =
        method === 'addManyToBatch'
          ? OutboundPreparationController.prototype.addManyToBatch
          : OutboundPreparationController.prototype.splitManyUnreserved;

      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['fulfillment.warehouse.operate']);
    });
  });

  it('validates batchId as a UUID at the route boundary', () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, OutboundPreparationController, 'addManyToBatch');

    expect(args).toEqual(
      expect.objectContaining({
        '5:0': expect.objectContaining({ data: 'batchId', pipes: [expect.any(ParseUUIDPipe)] }),
      }),
    );
  });
});
