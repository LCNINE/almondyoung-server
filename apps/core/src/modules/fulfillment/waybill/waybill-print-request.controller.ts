import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { RequireAnyPermission, RequirePermission, User } from '@app/authorization';
import {
  CreatePrintRequestDto,
  FinishPrintRequestDto,
  LatestPrintRequestsQueryDto,
  OpenPrintRequestsQueryDto,
  StartPrintRequestDto,
  WaybillPrintRequestDto,
} from './dto/waybill-print-request.dto';
import { WaybillPrintRequestService } from './waybill-print-request.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string };

function actorOf(user: AuthenticatedUser | undefined): { id: string } {
  const id = user?.userId ?? user?.id ?? user?.sub;
  if (!id) throw new UnauthorizedException('Authenticated actor is required');
  return { id };
}

@Controller()
export class WaybillPrintRequestController {
  constructor(private readonly requests: WaybillPrintRequestService) {}

  @RequirePermission('cs.inquiry.write')
  @Post('shipments/:shipmentId/waybill/print-requests')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '창고에 같은 번호 송장 출력을 요청한다. 열린 요청이 있으면 그것을 돌려준다' })
  @ApiOkResponse({ type: WaybillPrintRequestDto })
  request(
    @Param('shipmentId', ParseUUIDPipe) shipmentId: string,
    @Body() dto: CreatePrintRequestDto,
    @User() user: AuthenticatedUser,
  ) {
    return this.requests.request(shipmentId, dto.requestKey, actorOf(user));
  }

  @RequirePermission('fulfillment.shipment.read')
  @Get('waybill-print-requests/open')
  @ApiOperation({ summary: '창고의 열린 출력 요청' })
  @ApiOkResponse({ type: [WaybillPrintRequestDto] })
  open(@Query() query: OpenPrintRequestsQueryDto) {
    return this.requests.open(query.warehouseId);
  }

  @RequireAnyPermission('fulfillment.shipment.read', 'cs.inquiry.write')
  @Get('waybill-print-requests/latest')
  @ApiOperation({ summary: '상자마다 가장 최근 출력 요청' })
  @ApiOkResponse({ type: [WaybillPrintRequestDto] })
  latest(@Query() query: LatestPrintRequestsQueryDto) {
    return this.requests.latest(query.shipmentIds);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('waybill-print-requests/:id/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '프린터로 보내기 직전에 부른다' })
  @ApiOkResponse({ type: WaybillPrintRequestDto })
  start(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StartPrintRequestDto, @User() user: AuthenticatedUser) {
    return this.requests.start(id, dto.attempts, actorOf(user));
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('waybill-print-requests/:id/finish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '창고가 종이를 보고 요청을 닫는다' })
  @ApiOkResponse({ type: WaybillPrintRequestDto })
  finish(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FinishPrintRequestDto, @User() user: AuthenticatedUser) {
    return this.requests.finish(id, { attempts: dto.attempts, outcome: dto.outcome }, actorOf(user));
  }

  @RequirePermission('cs.inquiry.write')
  @Post('waybill-print-requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '창고가 출력을 누르기 전에 요청을 거둔다' })
  @ApiOkResponse({ type: WaybillPrintRequestDto })
  cancel(@Param('id', ParseUUIDPipe) id: string, @User() user: AuthenticatedUser) {
    return this.requests.cancel(id, actorOf(user));
  }
}
