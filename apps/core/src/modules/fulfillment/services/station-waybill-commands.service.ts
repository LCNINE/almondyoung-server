import { Injectable } from '@nestjs/common';
import { ConflictError } from '@app/shared';
import { ShipmentWaybillReader } from '../reader/shipment-waybill.reader';
import { WaybillService } from '../waybill/waybill.service';
import { ShipmentRecallService } from './shipment-recall.service';
import { StationWaybillCommandDto, StationWaybillCommandResultDto } from '../dto/station-waybill-command.dto';
import { ShipmentRecallActor } from '../dto/shipment-recall.dto';

@Injectable()
export class StationWaybillCommandsService {
  constructor(
    private readonly reader: ShipmentWaybillReader,
    private readonly waybills: WaybillService,
    private readonly recalls: ShipmentRecallService,
  ) {}

  async void(
    dto: StationWaybillCommandDto,
    idempotencyKey: string,
    actor: ShipmentRecallActor,
  ): Promise<StationWaybillCommandResultDto> {
    const target = await this.reader.stationTargetOf(dto.trackingNo, dto.warehouseId);

    await this.waybills.voidByOperator(
      target.waybillId,
      { reason: '발송 화면 송장삭제', reasonCode: 'other', requestChannel: 'station' },
      idempotencyKey,
      actor,
    );

    return { trackingNo: target.trackingNo, recipientMasked: target.recipientMasked };
  }

  async recall(
    dto: StationWaybillCommandDto,
    idempotencyKey: string,
    actor: ShipmentRecallActor,
  ): Promise<StationWaybillCommandResultDto> {
    const target = await this.reader.stationTargetOf(dto.trackingNo, dto.warehouseId);

    if (!target.dispatchAttemptId) throw new ConflictError('발송되지 않은 송장이에요');

    await this.recalls.report(
      target.shipmentId,
      target.dispatchAttemptId,
      {
        dispatchAttemptId: target.dispatchAttemptId,
        expectedManifestVersion: target.manifestVersion,
        physicalRecoveryConfirmed: true,
        reason: 'dispatch_mistake',
      },
      idempotencyKey,
      actor,
    );

    return { trackingNo: target.trackingNo, recipientMasked: target.recipientMasked };
  }
}
