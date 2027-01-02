import { Injectable } from '@nestjs/common';
import type { WaybillPrintRequestDto } from './dto/waybill-print-request.dto';
import { WaybillPrintRequestManager } from './waybill-print-request.manager';

@Injectable()
export class WaybillPrintRequestService {
  constructor(private readonly manager: WaybillPrintRequestManager) {}

  request(shipmentId: string, requestKey: string, actor: { id: string }): Promise<WaybillPrintRequestDto> {
    return this.manager.request(shipmentId, requestKey, actor);
  }

  open(warehouseId: string): Promise<WaybillPrintRequestDto[]> {
    return this.manager.open(warehouseId);
  }

  latest(shipmentIds: readonly string[]): Promise<WaybillPrintRequestDto[]> {
    return this.manager.latest(shipmentIds);
  }

  start(id: string, attempts: number, actor: { id: string }): Promise<WaybillPrintRequestDto> {
    return this.manager.start(id, attempts, actor);
  }

  finish(
    id: string,
    input: { attempts: number; outcome: 'printed' | 'not_printed' },
    actor: { id: string },
  ): Promise<WaybillPrintRequestDto> {
    return this.manager.finish(id, input, actor);
  }

  cancel(id: string, actor: { id: string }): Promise<WaybillPrintRequestDto> {
    return this.manager.cancel(id, actor);
  }
}
