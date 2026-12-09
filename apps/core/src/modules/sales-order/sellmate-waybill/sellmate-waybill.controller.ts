// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiConflictResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PiiResponse, RequirePermission, User } from '@app/authorization';
import { actorNameOf, type TokenUser } from '../manual-order-input/manual-order-actor';
import {
  SellmateOrderWaybillsDto,
  SellmateWaybillCorrectionLogDto,
  SellmateWaybillCorrectionRequestDto,
  SellmateWaybillCorrectionResultDto,
  SellmateWaybillApplyDto,
  SellmateWaybillPreviewDto,
  SellmateWaybillUploadDto,
  SellmateWaybillUploadLogDto,
} from './dto/sellmate-waybill.dto';
import { SellmateWaybillService } from './sellmate-waybill.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@ApiTags('Sellmate Waybills')
@Controller('sellmate-waybills')
export class SellmateWaybillController {
  constructor(private readonly service: SellmateWaybillService) {}

  @RequirePermission('order.sellmate_waybill.write')
  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: '셀메이트 발송파일 미리보기 — 줄마다 붙임·변경 없음·오류' })
  @ApiResponse({ status: 200, type: SellmateWaybillPreviewDto })
  preview(@Body() dto: SellmateWaybillUploadDto): Promise<SellmateWaybillPreviewDto> {
    return this.service.preview(dto.rows);
  }

  @RequirePermission('order.sellmate_waybill.write')
  @Post('apply')
  @HttpCode(200)
  @ApiOperation({ summary: '셀메이트 발송파일 적용 — 오류 줄은 빼고 송장을 붙인다' })
  @ApiResponse({ status: 200, type: SellmateWaybillApplyDto })
  apply(@Body() dto: SellmateWaybillUploadDto, @User() user?: TokenUser): Promise<SellmateWaybillApplyDto> {
    const userId = typeof user?.userId === 'string' && UUID.test(user.userId) ? user.userId : null;

    return this.service.apply(dto.fileName, dto.rows, { userId, name: actorNameOf(user) });
  }

  @RequirePermission('order.order.read')
  @Get('uploads')
  @ApiOperation({ summary: '셀메이트 발송파일 올린 기록(최근 20개)' })
  @ApiResponse({ status: 200, type: [SellmateWaybillUploadLogDto] })
  listUploads(): Promise<SellmateWaybillUploadLogDto[]> {
    return this.service.listUploads();
  }

  @RequirePermission('order.sellmate_waybill.write')
  @Post('corrections')
  @HttpCode(200)
  @ApiOperation({
    summary: '업로드 송장 정정 — 무효·복구·교체·옮기기. 사유와 Idempotency-Key 헤더가 필요하다',
  })
  @ApiResponse({ status: 200, type: SellmateWaybillCorrectionResultDto })
  @ApiConflictResponse({
    description: '`SELLMATE_WAYBILL_*` 판정 거절 · `SELLMATE_WAYBILL_IDEMPOTENCY_MISMATCH` 같은 키에 다른 요청',
  })
  correct(
    @Body() dto: SellmateWaybillCorrectionRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user?: TokenUser,
  ): Promise<SellmateWaybillCorrectionResultDto> {
    // 정정은 누가 했는지가 감사의 핵심이라 담당자를 모르면 받지 않는다
    const userId = typeof user?.userId === 'string' && UUID.test(user.userId) ? user.userId : null;
    if (!userId) throw new UnauthorizedException('Authenticated actor is required');

    return this.service.correct(dto, idempotencyKey ?? '', { userId, name: actorNameOf(user) });
  }

  // 사유는 담당자가 쓰는 자유 문구라 고객 정보가 섞일 수 있다. 접속기록은 원 주문·받은 주문 양쪽에 남긴다.
  // 담당자 이름은 직원 정보, 송장·주문번호는 개인정보 종류가 아니다(업로드 목록·주문내역과 같은 기준)
  @PiiResponse({
    fields: { reason: 'text' },
    subjects: [
      { path: 'fromSalesOrderId', type: 'sales_order' },
      { path: 'toSalesOrderId', type: 'sales_order' },
    ],
    reveal: true,
  })
  @RequirePermission('order.order.read')
  @Get('corrections/:correctionId')
  @ApiOperation({ summary: '정정 결과 다시 보기 — 응답을 못 받았을 때 같은 키로 다시 내거나 이 id 로 확인한다' })
  @ApiResponse({ status: 200, type: SellmateWaybillCorrectionLogDto })
  getCorrection(@Param('correctionId', ParseUUIDPipe) correctionId: string): Promise<SellmateWaybillCorrectionLogDto> {
    return this.service.getCorrection(correctionId);
  }

  @PiiResponse({
    fields: { 'corrections[].reason': 'text' },
    subjects: [
      { param: 'salesOrderId', type: 'sales_order' },
      { path: 'corrections[].fromSalesOrderId', type: 'sales_order' },
      { path: 'corrections[].toSalesOrderId', type: 'sales_order' },
    ],
    reveal: true,
  })
  @RequirePermission('order.order.read')
  @Get('orders/:salesOrderId')
  @ApiOperation({ summary: '주문의 업로드 송장(무효 포함)과 정정 이력' })
  @ApiResponse({ status: 200, type: SellmateOrderWaybillsDto })
  listForOrder(@Param('salesOrderId', ParseUUIDPipe) salesOrderId: string): Promise<SellmateOrderWaybillsDto> {
    return this.service.listForOrder(salesOrderId);
  }
}
