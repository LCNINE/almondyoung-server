import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PiiResponse, User, RequirePermission } from '@app/authorization';
import {
  ConfirmLabelPrintDto,
  LabelPrintConfirmationDto,
  WaybillLabelQueryDto,
  WaybillLabelResponseDto,
} from './dto/waybill.dto';
import { WaybillLabelService } from './waybill-label.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string };

@Controller()
export class WaybillLabelController {
  constructor(private readonly labels: WaybillLabelService) {}

  // 한진 자체출력 운송장. 기본은 ZPL, format=bmp 는 윈도우 드라이버 인쇄용 그림. 부작용 없음 — 재출력은 같은 호출을 한 번 더.
  @PiiResponse({
    fields: { data: 'text' },
    subjects: [{ param: 'shipmentId', type: 'shipment' }],
    rawWith: OPEN_WITH_RECIPIENT,
    opaque: true,
  })
  @RequirePermission('fulfillment.shipment.read')
  @Get('shipments/:shipmentId/waybill/label')
  @ApiOkResponse({ type: WaybillLabelResponseDto })
  label(@Param('shipmentId') shipmentId: string, @Query() query: WaybillLabelQueryDto) {
    return this.labels.renderLabel(shipmentId, query.format ?? 'zpl');
  }

  // 배치 카드의 «재출력 필요 N» 과 「실패·미인쇄만 다시」 대상(never_printed·reprint_required). 조회 전용.
  @RequirePermission('fulfillment.shipment.read')
  @Get('outbound-batches/:batchId/waybill-label-states')
  labelStates(@Param('batchId') batchId: string) {
    return this.labels.statesForBatch(batchId);
  }

  // 앱이 프린터 전송에 성공한 뒤에만 부른다. 현재 내용과 다르면 409 LABEL_CONTENT_CHANGED → 앱이 다시 렌더한다.
  @RequirePermission('fulfillment.warehouse.operate')
  @Post('shipments/:shipmentId/waybill/label-prints')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: LabelPrintConfirmationDto })
  confirmPrint(
    @Param('shipmentId') shipmentId: string,
    @Body() dto: ConfirmLabelPrintDto,
    @User() user: AuthenticatedUser,
  ) {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return this.labels.confirmPrint(shipmentId, dto.fingerprint, { id });
  }
}
