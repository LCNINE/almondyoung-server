// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { actorNameOf, type TokenUser } from '../manual-order-input/manual-order-actor';
import {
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
}
