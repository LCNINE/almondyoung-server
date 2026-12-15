import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PiiResponse, RequirePermission, User } from '@app/authorization';
import { CarrierTrackingService } from '../carrier-tracking/carrier-tracking.service';
import {
  CarrierTrackingAttentionDto,
  CarrierTrackingConfirmResultDto,
  CarrierTrackingShipmentDto,
  CarrierTrackingSummaryDto,
  ConfirmCarrierTrackingDto,
} from '../carrier-tracking/dto/carrier-tracking.dto';
import {
  ConsignmentHandoverResultDto,
  ConsignmentRevocationResultDto,
  ConsignmentWaybillPageDto,
  ConsignmentWaybillQueryDto,
  RecordConsignmentHandoverDto,
  RecordConsignmentRevocationDto,
} from '../carrier-tracking/dto/consignment-waybill.dto';
import type { ShipmentPlanningActor } from '../dto/shipment-planning.dto';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] } | undefined;

/** 우리는 출고했는데 택배사는 어떻게 알고 있는지 맞춰 본다 */
@ApiTags('Carrier tracking')
@Controller('carrier-tracking')
export class CarrierTrackingController {
  constructor(private readonly service: CarrierTrackingService) {}

  @RequirePermission('fulfillment.order.read')
  @Get('attention/summary')
  @ApiOperation({ summary: '택배사 확인이 필요한 송장 수' })
  @ApiOkResponse({ type: CarrierTrackingSummaryDto })
  summary(): Promise<CarrierTrackingSummaryDto> {
    return this.service.summary();
  }

  @PiiResponse({
    fields: {
      'items[].box.ordererName': 'name',
      'items[].box.recipientName': 'name',
    },
    subjects: [{ path: 'items[].shipmentId', type: 'shipment' }],
    rawWithByField: {
      'items[].box.ordererName': OPEN_WITH_RECIPIENT,
      'items[].box.recipientName': OPEN_WITH_RECIPIENT,
    },
  })
  @RequirePermission('fulfillment.order.read')
  @Get('attention')
  @ApiOperation({ summary: '택배사 확인이 필요한 송장 목록' })
  @ApiOkResponse({ type: CarrierTrackingAttentionDto })
  attention(): Promise<CarrierTrackingAttentionDto> {
    return this.service.attention();
  }

  @RequirePermission('fulfillment.order.read')
  @Get('shipments/:shipmentId')
  @ApiOperation({ summary: '상자 하나의 출고별 택배사 상태' })
  @ApiOkResponse({ type: CarrierTrackingShipmentDto })
  forShipment(@Param('shipmentId', new ParseUUIDPipe()) shipmentId: string): Promise<CarrierTrackingShipmentDto> {
    return this.service.forShipment(shipmentId);
  }

  @RequirePermission('fulfillment.shipment.read')
  @Get('holders/:holderId/waybills')
  @ApiOperation({ summary: '위탁 화주 상자별 출고 송장 — 지금 번호·옛 번호와 택배사 접수 확인' })
  @ApiOkResponse({ type: ConsignmentWaybillPageDto })
  @ApiResponse({ status: 400, description: '화주 id·기간·페이지 값이 올바르지 않습니다.' })
  @ApiResponse({ status: 403, description: '출고 작업 조회 권한이 없습니다.' })
  @ApiResponse({ status: 404, description: '화주를 찾을 수 없습니다.' })
  consignmentWaybills(
    @Param('holderId', new ParseUUIDPipe()) holderId: string,
    @Query() query: ConsignmentWaybillQueryDto,
  ): Promise<ConsignmentWaybillPageDto> {
    return this.service.consignmentWaybills(holderId, query);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('attempts/:dispatchAttemptId/checks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '택배사에 지금 다시 조회' })
  @ApiOkResponse({ type: CarrierTrackingShipmentDto })
  recheck(
    @Param('dispatchAttemptId', new ParseUUIDPipe()) dispatchAttemptId: string,
  ): Promise<CarrierTrackingShipmentDto> {
    return this.service.recheck(dispatchAttemptId);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('attempts/:dispatchAttemptId/confirmations')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '택배사에 확인한 내용 기록' })
  @ApiOkResponse({ type: CarrierTrackingConfirmResultDto })
  confirm(
    @Param('dispatchAttemptId', new ParseUUIDPipe()) dispatchAttemptId: string,
    @Body() dto: ConfirmCarrierTrackingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user?: AuthenticatedUser,
  ): Promise<CarrierTrackingConfirmResultDto> {
    const actorId = user?.userId ?? user?.id ?? user?.sub;
    if (!actorId) throw new UnauthorizedException('Authenticated actor is required');
    return this.service.confirm(dispatchAttemptId, dto, idempotencyKey ?? '', actorId);
  }

  @RequirePermission('fulfillment.consignment.notify')
  @Post('holders/:holderId/handovers')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '위탁 업체에 지금 번호를 알렸음을 기록' })
  @ApiOkResponse({ type: ConsignmentHandoverResultDto })
  @ApiResponse({ status: 409, description: '알릴 번호가 그새 바뀐 상자가 있다 — 다시 불러온 뒤 기록' })
  recordHandover(
    @Param('holderId', new ParseUUIDPipe()) holderId: string,
    @Body() dto: RecordConsignmentHandoverDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user?: AuthenticatedUser,
  ): Promise<ConsignmentHandoverResultDto> {
    return this.service.recordHandover(holderId, dto, idempotencyKey ?? '', this.actor(user));
  }

  @RequirePermission('fulfillment.consignment.notify')
  @Post('holders/:holderId/revocations')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '위탁 업체에 알렸던 번호가 무효라고 알렸음을 기록(택배사 접수 취소와는 별개)' })
  @ApiOkResponse({ type: ConsignmentRevocationResultDto })
  @ApiResponse({ status: 409, description: '무효를 알릴 상자가 아닌 것이 있다 — 다시 불러온 뒤 기록' })
  recordRevocation(
    @Param('holderId', new ParseUUIDPipe()) holderId: string,
    @Body() dto: RecordConsignmentRevocationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user?: AuthenticatedUser,
  ): Promise<ConsignmentRevocationResultDto> {
    return this.service.recordRevocation(holderId, dto, idempotencyKey ?? '', this.actor(user));
  }

  private actor(user: AuthenticatedUser): ShipmentPlanningActor {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return { id, roles: Array.isArray(user?.roles) ? user.roles : [] };
  }
}
