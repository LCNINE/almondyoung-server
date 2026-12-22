import { unwrapPreparedOutbound } from './outbound-preparation-http';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { forceDispatchDecisionFrom } from '../../../platform/auth/force-dispatch-authorization';
import { PermissionCheckpoints, User, RequirePermission, RequireAnyPermission } from '@app/authorization';
import { ForceSimpleOutboundDto, SimpleOutboundScanDto, SimpleOutboundStateDto } from '../dto/simple-outbound.dto';
import { ShipmentWaybillReader, ShipmentByWaybillResult } from '../reader/shipment-waybill.reader';
import { SimpleOutboundService } from '../services/simple-outbound.service';
import { StationWaybillCommandsService } from '../services/station-waybill-commands.service';
import { StationWaybillCommandDto, StationWaybillCommandResultDto } from '../dto/station-waybill-command.dto';
import { RecordsOutboundRejection } from '../scan-rejections/outbound-rejection.interceptor';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] } | undefined;

/**
 * 단순출고 진입점 4종 — 운송장번호 조회, 스캔(피킹+검수+자동출고), 강제완료, 스캔목록 삭제.
 * 라우트 순서 주의: `by-waybill` 이 `ShipmentController` 의 `:id` 라우트에 가려지지
 * 않도록 이 컨트롤러가 `fulfillment.module.ts` 의 `controllers` 배열에서
 * `ShipmentController` 보다 먼저 등록돼야 한다.
 */
@ApiTags('Shipments')
@Controller('shipments')
export class SimpleOutboundController {
  constructor(
    private readonly simpleOutbound: SimpleOutboundService,
    private readonly waybills: ShipmentWaybillReader,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly stationCommands: StationWaybillCommandsService,
  ) {}

  @RequirePermission('fulfillment.shipment.read')
  @Get('by-waybill')
  @ApiOperation({ summary: '운송장번호로 상자와 라인 진행 조회 (단순출고 진입점)' })
  async byWaybill(
    @Query('trackingNo') trackingNo?: string,
    @Query('warehouseId', new ParseUUIDPipe({ optional: true })) warehouseId?: string,
  ): Promise<ShipmentByWaybillResult> {
    if (!trackingNo?.trim()) throw new BadRequestException('trackingNo is required');
    return warehouseId === undefined
      ? this.waybills.byTrackingNo(trackingNo)
      : this.waybills.byTrackingNo(trackingNo, warehouseId);
  }

  @RequirePermission('fulfillment.waybill.station_void')
  @Post('by-waybill/void')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '발송 화면 송장삭제 — 송장번호만으로 송장을 무효화' })
  async voidByWaybill(
    @Body() dto: StationWaybillCommandDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<StationWaybillCommandResultDto> {
    return this.stationCommands.void(dto, this.idempotencyKey(idempotencyKey), this.actor(user));
  }

  @RequirePermission('fulfillment.dispatch.station_recall')
  @Post('by-waybill/recall')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '발송 화면 발송취소 — 송장번호만으로 발송 회수' })
  async recallByWaybill(
    @Body() dto: StationWaybillCommandDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<StationWaybillCommandResultDto> {
    return this.stationCommands.recall(dto, this.idempotencyKey(idempotencyKey), this.actor(user));
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post(':shipmentId/simple-outbound-scans')
  @RecordsOutboundRejection('shipment.simple_outbound.scan')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '단순출고 스캔 — 피킹·검수·자동 출고를 한 트랜잭션에서 처리' })
  async scan(
    @Param('shipmentId') shipmentId: string,
    @Body() dto: SimpleOutboundScanDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<SimpleOutboundStateDto> {
    return unwrapPreparedOutbound(
      await this.simpleOutbound.scan(shipmentId, {
        barcode: dto.barcode,
        quantity: dto.quantity,
        actor: this.actor(user),
        idempotencyKey: this.idempotencyKey(idempotencyKey),
      }),
    );
  }

  @RequireAnyPermission('fulfillment.dispatch.force', 'fulfillment.dispatch.station_force')
  @Post(':shipmentId/simple-outbound-forces')
  @RecordsOutboundRejection('shipment.simple_outbound.force')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '단순출고 강제완료 — 미피킹 수량을 채우고 강제 출고' })
  async force(
    @Param('shipmentId') shipmentId: string,
    @Body() dto: ForceSimpleOutboundDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
    @Req() request: unknown,
  ): Promise<SimpleOutboundStateDto> {
    const authorization = forceDispatchDecisionFrom(request);
    // 판정 지점 집계만 남긴다 — 결과는 위 낙인을 받은 서비스가 정한다.
    this.checkpoints.checkRoute('fulfillment.force_dispatch_decision', request, [
      'fulfillment.dispatch.force',
      'fulfillment.dispatch.station_force',
    ]);
    return unwrapPreparedOutbound(
      await this.simpleOutbound.forceComplete(shipmentId, {
        reason: dto.reason,
        csCaseId: dto.csCaseId,
        note: dto.note,
        actor: this.actor(user),
        idempotencyKey: this.idempotencyKey(idempotencyKey),
        authorization,
      }),
    );
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post(':shipmentId/simple-outbound-resets')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '단순출고 스캔목록 삭제 — 이 상자에 찍은 상품을 전부 제자리로 되돌린다' })
  async reset(
    @Param('shipmentId') shipmentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<SimpleOutboundStateDto> {
    return unwrapPreparedOutbound(
      await this.simpleOutbound.reset(shipmentId, {
        actor: this.actor(user),
        idempotencyKey: this.idempotencyKey(idempotencyKey),
      }),
    );
  }

  private actor(user: AuthenticatedUser) {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return { id, roles: user?.roles ?? [] };
  }

  private idempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) throw new BadRequestException('Idempotency-Key header is required');
    return key;
  }
}
