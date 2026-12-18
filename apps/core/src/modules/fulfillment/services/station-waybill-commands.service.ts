import { Injectable } from '@nestjs/common';
import { ShipmentWaybillReader } from '../reader/shipment-waybill.reader';
import { WaybillService } from '../waybill/waybill.service';
import { ShipmentRecallService } from './shipment-recall.service';
import { StationWaybillCommandDto, StationWaybillCommandResultDto } from '../dto/station-waybill-command.dto';
import { ShipmentRecallActor } from '../dto/shipment-recall.dto';

const VOID_REASON = '발송 화면 송장삭제';
const RECALL_REASON = 'dispatch_mistake';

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
    const replay = await this.reader.stationReplayOf({
      operationType: 'waybill_void',
      reason: VOID_REASON,
      idempotencyKey,
      ...dto,
      actorId: actor.id,
    });
    if (replay) return replay;

    const target = await this.reader.stationVoidTargetOf(dto.trackingNo, dto.warehouseId);

    await this.waybills.voidByOperator(
      target.waybillId,
      { reason: VOID_REASON, reasonCode: 'other', requestChannel: 'station' },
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
    const replay = await this.reader.stationReplayOf({
      operationType: 'recall',
      reason: RECALL_REASON,
      idempotencyKey,
      ...dto,
      actorId: actor.id,
    });
    if (replay) return replay;

    const target = await this.reader.stationRecallTargetOf(dto.trackingNo, dto.warehouseId);

    await this.recalls.report(
      target.shipmentId,
      target.dispatchAttemptId,
      {
        dispatchAttemptId: target.dispatchAttemptId,
        expectedManifestVersion: target.manifestVersion,
        physicalRecoveryConfirmed: true,
        reason: RECALL_REASON,
      },
      idempotencyKey,
      actor,
    );

    return { trackingNo: target.trackingNo, recipientMasked: target.recipientMasked };
  }
}
