import { Test } from '@nestjs/testing';
import { ConflictError } from '@app/shared';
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

async function setup(over: Partial<typeof target> | { dispatchAttemptId: null } = {}) {
  const reader = { stationTargetOf: jest.fn().mockResolvedValue({ ...target, ...over }) };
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

    expect(reader.stationTargetOf).toHaveBeenCalledWith('T-1', 'wh-1');
    expect(waybills.voidByOperator).toHaveBeenCalledWith(
      'wb-1',
      { reason: '발송 화면 송장삭제', reasonCode: 'other', requestChannel: 'station' },
      'idem-1',
      actor,
    );
    expect(result).toEqual({ trackingNo: 'T-1', recipientMasked: '홍*동' });
  });

  it('recall 은 찾은 상자·발송 시도·계획 버전으로 dispatch_mistake·physicalRecoveryConfirmed true 를 넘긴다', async () => {
    const { service, recalls } = await setup();

    const result = await service.recall(dto, 'idem-2', actor);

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

  it('recall 대상에 dispatched 발송 시도가 없으면 ConflictError(발송되지 않은 송장이에요) 이고 회수를 부르지 않는다', async () => {
    const { service, recalls } = await setup({ dispatchAttemptId: null });

    await expect(service.recall(dto, 'idem-3', actor)).rejects.toThrow(new ConflictError('발송되지 않은 송장이에요'));
    expect(recalls.report).not.toHaveBeenCalled();
  });
});
