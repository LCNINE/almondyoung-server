import { Test } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { ShipmentWaybillReader } from '../reader/shipment-waybill.reader';
import { WaybillService } from '../waybill/waybill.service';
import { ShipmentRecallService } from './shipment-recall.service';
import { StationWaybillCommandsService } from './station-waybill-commands.service';

const target = {
  trackingNo: 'T-1',
  shipmentId: 'ship-1',
  shipmentStatus: 'dispatched',
  waybillId: 'wb-1',
  manifestVersion: 3,
  dispatchAttemptId: 'att-1',
  recipientMasked: '홍*동',
};
const dto = { trackingNo: 'T-1', warehouseId: 'wh-1' };
const actor = { id: 'u-1', roles: [] };

async function setup(replay: { trackingNo: string; recipientMasked: string } | null = null) {
  const reader = {
    stationReplayOf: jest.fn().mockResolvedValue(replay),
    stationVoidTargetOf: jest.fn().mockResolvedValue({ ...target, dispatchAttemptId: null, shipmentStatus: 'planned' }),
    stationRecallTargetOf: jest.fn().mockResolvedValue(target),
  };
  const waybills = { voidByOperator: jest.fn().mockResolvedValue({}) };
  const recalls = { report: jest.fn().mockResolvedValue({}) };
  const moduleRef = await Test.createTestingModule({
    providers: [
      StationWaybillCommandsService,
      { provide: ShipmentWaybillReader, useValue: reader },
      { provide: WaybillService, useValue: waybills },
      { provide: ShipmentRecallService, useValue: recalls },
    ],
  }).compile();

  return { service: moduleRef.get(StationWaybillCommandsService), reader, waybills, recalls };
}

describe('StationWaybillCommandsService', () => {
  it('void 는 찾은 waybillId 로 사유 other·발송 화면 송장삭제·station 을 넘기고 수령자·송장번호를 돌려준다', async () => {
    const { service, reader, waybills } = await setup();

    const result = await service.void(dto, 'idem-1', actor);

    expect(reader.stationReplayOf).toHaveBeenCalledWith({
      operationType: 'waybill_void',
      reason: '발송 화면 송장삭제',
      idempotencyKey: 'idem-1',
      trackingNo: 'T-1',
      warehouseId: 'wh-1',
      actorId: 'u-1',
    });
    expect(reader.stationVoidTargetOf).toHaveBeenCalledWith('T-1', 'wh-1');
    expect(waybills.voidByOperator).toHaveBeenCalledWith(
      'wb-1',
      { reason: '발송 화면 송장삭제', reasonCode: 'other', requestChannel: 'station' },
      'idem-1',
      actor,
    );
    expect(result).toEqual({ trackingNo: 'T-1', recipientMasked: '홍*동' });
  });

  it('recall 은 찾은 상자·발송 시도·계획 버전으로 dispatch_mistake·physicalRecoveryConfirmed true 를 넘긴다', async () => {
    const { service, reader, recalls } = await setup();

    const result = await service.recall(dto, 'idem-2', actor);

    expect(reader.stationReplayOf).toHaveBeenCalledWith({
      operationType: 'recall',
      reason: 'dispatch_mistake',
      idempotencyKey: 'idem-2',
      trackingNo: 'T-1',
      warehouseId: 'wh-1',
      actorId: 'u-1',
    });
    expect(reader.stationRecallTargetOf).toHaveBeenCalledWith('T-1', 'wh-1');
    expect(recalls.report).toHaveBeenCalledWith(
      'ship-1',
      'att-1',
      {
        dispatchAttemptId: 'att-1',
        expectedManifestVersion: 3,
        physicalRecoveryConfirmed: true,
        reason: 'dispatch_mistake',
      },
      'idem-2',
      actor,
    );
    expect(result).toEqual({ trackingNo: 'T-1', recipientMasked: '홍*동' });
  });

  it('같은 키로 이미 끝난 void 를 다시 부르면 대상을 다시 찾지 않고 같은 결과를 돌려준다', async () => {
    const { service, reader, waybills } = await setup({ trackingNo: 'T-1', recipientMasked: '홍*동' });

    const result = await service.void(dto, 'idem-1', actor);

    expect(result).toEqual({ trackingNo: 'T-1', recipientMasked: '홍*동' });
    expect(reader.stationVoidTargetOf).not.toHaveBeenCalled();
    expect(waybills.voidByOperator).not.toHaveBeenCalled();
  });

  it('같은 키로 이미 끝난 recall 을 다시 부르면 대상을 다시 찾지 않고 같은 결과를 돌려준다', async () => {
    const { service, reader, recalls } = await setup({ trackingNo: 'T-1', recipientMasked: '홍*동' });

    const result = await service.recall(dto, 'idem-2', actor);

    expect(result).toEqual({ trackingNo: 'T-1', recipientMasked: '홍*동' });
    expect(reader.stationRecallTargetOf).not.toHaveBeenCalled();
    expect(recalls.report).not.toHaveBeenCalled();
  });

  it('같은 키를 다른 송장에 쓰면 reader 의 FULFILLMENT_IDEMPOTENCY_MISMATCH 를 그대로 내고 명령을 부르지 않는다', async () => {
    const { service, reader, waybills, recalls } = await setup();
    const mismatch = new ConflictException({ code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' });
    reader.stationReplayOf.mockRejectedValue(mismatch);

    await expect(service.void(dto, 'idem-1', actor)).rejects.toBe(mismatch);
    await expect(service.recall(dto, 'idem-2', actor)).rejects.toBe(mismatch);
    expect(waybills.voidByOperator).not.toHaveBeenCalled();
    expect(recalls.report).not.toHaveBeenCalled();
  });

  it('대상이 거절되면(발송 안 됨·이미 발송) 명령을 부르지 않는다', async () => {
    const { service, reader, waybills, recalls } = await setup();
    reader.stationVoidTargetOf.mockRejectedValue(new ConflictException({ code: 'STATION_WAYBILL_ALREADY_DISPATCHED' }));
    reader.stationRecallTargetOf.mockRejectedValue(new ConflictException({ code: 'STATION_WAYBILL_NOT_DISPATCHED' }));

    await expect(service.void(dto, 'idem-1', actor)).rejects.toMatchObject({
      response: { code: 'STATION_WAYBILL_ALREADY_DISPATCHED' },
    });
    await expect(service.recall(dto, 'idem-2', actor)).rejects.toMatchObject({
      response: { code: 'STATION_WAYBILL_NOT_DISPATCHED' },
    });
    expect(waybills.voidByOperator).not.toHaveBeenCalled();
    expect(recalls.report).not.toHaveBeenCalled();
  });
});
