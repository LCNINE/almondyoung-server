// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import {
  SellmateWaybillManager,
  type SellmateWaybillActor,
  type SellmateWaybillCorrectionRequest,
  type SellmateWaybillCorrectionResult,
} from './sellmate-waybill.manager';
import { SellmateWaybillReader } from './sellmate-waybill.reader';
import type { SellmateWaybillInputRow } from './sellmate-waybill.rules';
import type {
  SellmateOrderWaybillsDto,
  SellmateWaybillCorrectionLogDto,
  SellmateWaybillApplyDto,
  SellmateWaybillPreviewDto,
  SellmateWaybillUploadLogDto,
} from './dto/sellmate-waybill.dto';

@Injectable()
export class SellmateWaybillService {
  constructor(
    private readonly reader: SellmateWaybillReader,
    private readonly manager: SellmateWaybillManager,
  ) {}

  async preview(rows: SellmateWaybillInputRow[]): Promise<SellmateWaybillPreviewDto> {
    const { rows: judged, counts } = await this.reader.preview(rows);

    return {
      counts,
      rows: judged.map(({ line, orderNo, carrier, trackingNo, verdict, error }) => ({
        line,
        orderNo,
        carrier,
        trackingNo,
        verdict,
        error,
      })),
    };
  }

  apply(
    fileName: string,
    rows: SellmateWaybillInputRow[],
    actor: SellmateWaybillActor,
  ): Promise<SellmateWaybillApplyDto> {
    return this.manager.apply(fileName, rows, actor);
  }

  listUploads(): Promise<SellmateWaybillUploadLogDto[]> {
    return this.reader.listUploads();
  }

  correct(
    request: SellmateWaybillCorrectionRequest,
    idempotencyKey: string,
    actor: { userId: string; name: string | null },
  ): Promise<SellmateWaybillCorrectionResult> {
    return this.manager.correct(request, idempotencyKey, actor);
  }

  async getCorrection(correctionId: string): Promise<SellmateWaybillCorrectionLogDto> {
    const row = await this.reader.getCorrection(correctionId);
    if (!row) throw new NotFoundError('SELLMATE_WAYBILL_CORRECTION_NOT_FOUND');
    return toCorrectionLog(row);
  }

  async listForOrder(salesOrderId: string): Promise<SellmateOrderWaybillsDto> {
    const { waybills, corrections, orderNoById } = await this.reader.listForOrder(salesOrderId);
    return {
      waybills,
      corrections: corrections.map((row) => ({
        ...toCorrectionLog(row),
        fromOrderNo: orderNoById.get(row.fromSalesOrderId) ?? null,
        toOrderNo: row.toSalesOrderId ? (orderNoById.get(row.toSalesOrderId) ?? null) : null,
      })),
    };
  }
}

// 감사 행에서 요청 키·바디 해시는 내보내지 않는다
function toCorrectionLog(row: {
  id: string;
  kind: SellmateWaybillCorrectionLogDto['kind'];
  waybillId: string;
  newWaybillId: string | null;
  fromSalesOrderId: string;
  toSalesOrderId: string | null;
  fromCarrier: string;
  fromTrackingNo: string;
  toCarrier: string | null;
  toTrackingNo: string | null;
  reason: string;
  actorName: string | null;
  createdAt: Date;
}): SellmateWaybillCorrectionLogDto {
  return {
    id: row.id,
    kind: row.kind,
    waybillId: row.waybillId,
    newWaybillId: row.newWaybillId,
    fromSalesOrderId: row.fromSalesOrderId,
    toSalesOrderId: row.toSalesOrderId,
    fromCarrier: row.fromCarrier,
    fromTrackingNo: row.fromTrackingNo,
    toCarrier: row.toCarrier,
    toTrackingNo: row.toTrackingNo,
    reason: row.reason,
    actorName: row.actorName,
    createdAt: row.createdAt,
  };
}
