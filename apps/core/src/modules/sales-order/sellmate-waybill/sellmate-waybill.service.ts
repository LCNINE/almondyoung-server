// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { SellmateWaybillManager, type SellmateWaybillActor } from './sellmate-waybill.manager';
import { SellmateWaybillReader } from './sellmate-waybill.reader';
import type { SellmateWaybillInputRow } from './sellmate-waybill.rules';
import type {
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
    const errorsFirst = [...judged].sort((a, b) => Number(b.verdict === 'error') - Number(a.verdict === 'error'));

    return {
      counts,
      rows: errorsFirst.map(({ line, orderNo, carrier, trackingNo, verdict, error }) => ({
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
}
