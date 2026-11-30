import { Controller, Post, Get, Param, Query, HttpCode, HttpStatus, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiQuery } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { UnifiedReservationService } from '../../shared/services/unified-reservation.service';
import { FulfillmentReservationReconciliationService } from '../services/fulfillment-reservation-reconciliation.service';
import { ReservationDto, ReservationSummaryDto } from '../dto/reservation/reservation-response.dto';
import { ReservationOrderCandidatesQueryDto } from '../dto/reservation/order-candidates-query.dto';
import { ReservationOrderCandidatesResponseDto } from '../dto/reservation/order-candidates-response.dto';
import { ReservationOrderCandidatesService } from '../services/reservation-order-candidates.service';
import { FulfillmentOrderReservationsQueryDto } from '../dto/reservation/fulfillment-order-reservations-query.dto';
import { FulfillmentOrderReservationsResponseDto } from '../dto/reservation/fulfillment-order-reservations-response.dto';
import { FulfillmentOrderReservationsService } from '../services/fulfillment-order-reservations.service';

@ApiTags('Inventory - Reservations')
@Controller('inventory/reservations')
export class ReservationController {
  constructor(
    private readonly unifiedReservation: UnifiedReservationService,
    private readonly reconciliation: FulfillmentReservationReconciliationService,
    private readonly orderCandidates: ReservationOrderCandidatesService,
    private readonly fulfillmentOrderReservations: FulfillmentOrderReservationsService,
  ) {}

  @RequirePermission('inventory.stock.read')
  @Get('by-fulfillment-order/:foId')
  @ApiOperation({ summary: '출고주문에 귀속된 확정 예약 조회' })
  @ApiResponse({ status: 200, type: FulfillmentOrderReservationsResponseDto })
  @ApiResponse({ status: 400, description: '출고주문 ID나 페이지 값이 올바르지 않습니다.' })
  @ApiResponse({ status: 403, description: '재고 조회 권한이 없습니다.' })
  @ApiResponse({ status: 404, description: '출고주문을 찾을 수 없습니다.' })
  async getReservationsByFulfillmentOrder(
    @Param('foId', new ParseUUIDPipe({ version: 'all' })) foId: string,
    @Query() query: FulfillmentOrderReservationsQueryDto,
  ): Promise<FulfillmentOrderReservationsResponseDto> {
    return this.fulfillmentOrderReservations.list(foId, query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('order-candidates')
  @ApiOperation({ summary: '주문번호와 일치하는 판매주문·출고주문 후보 조회' })
  @ApiResponse({ status: 200, type: ReservationOrderCandidatesResponseDto })
  @ApiResponse({ status: 403, description: '재고 조회 권한이 없습니다.' })
  async getOrderCandidates(
    @Query() query: ReservationOrderCandidatesQueryDto,
  ): Promise<ReservationOrderCandidatesResponseDto> {
    return this.orderCandidates.list(query);
  }

  /**
   * 특정 Target의 예약 조회
   */
  @RequirePermission('inventory.stock.read')
  @Get('by-target')
  @ApiOperation({
    summary: 'Target별 예약 조회',
    description: 'FO가 예약한 모든 SKU 정보를 조회합니다.',
  })
  @ApiQuery({
    name: 'targetType',
    description: '대상 타입',
    enum: ['FULFILLMENT_ORDER'],
    example: 'FULFILLMENT_ORDER',
  })
  @ApiQuery({
    name: 'targetId',
    description: '대상 ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiResponse({
    status: 200,
    description: '예약 목록',
    type: [ReservationDto],
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getReservationsByTarget(
    @Query('targetType') targetType: string,
    @Query('targetId') targetId: string,
  ): Promise<ReservationDto[]> {
    const reservations = await this.unifiedReservation.getReservationsByTarget(targetType, targetId);

    return reservations as ReservationDto[];
  }

  /**
   * 특정 SKU의 예약 조회
   */
  @RequirePermission('inventory.stock.read')
  @Get('by-sku/:skuId')
  @ApiOperation({
    summary: 'SKU별 예약 조회',
    description: '특정 SKU가 어떤 FO/Task에 예약되어 있는지 조회합니다.',
  })
  @ApiParam({
    name: 'skuId',
    description: 'SKU ID',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  @ApiQuery({
    name: 'warehouseId',
    description: '창고 ID (선택적)',
    required: false,
    example: '550e8400-e29b-41d4-a716-446655440002',
  })
  @ApiResponse({
    status: 200,
    description: '예약 목록',
    type: [ReservationDto],
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getReservationsBySku(
    @Param('skuId') skuId: string,
    @Query('warehouseId') warehouseId?: string,
  ): Promise<ReservationDto[]> {
    const reservations = await this.unifiedReservation.getReservationsBySku(skuId, warehouseId);

    return reservations as ReservationDto[];
  }

  /**
   * 창고별 예약 통계
   */
  @RequirePermission('inventory.stock.read')
  @Get('summary/:warehouseId')
  @ApiOperation({
    summary: '창고별 예약 통계',
    description: '특정 창고의 SKU별 예약 현황을 조회합니다.',
  })
  @ApiParam({
    name: 'warehouseId',
    description: '창고 ID',
    example: '550e8400-e29b-41d4-a716-446655440002',
  })
  @ApiResponse({
    status: 200,
    description: '예약 통계',
    type: [ReservationSummaryDto],
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getReservationSummary(@Param('warehouseId') warehouseId: string): Promise<ReservationSummaryDto[]> {
    const summary = await this.unifiedReservation.getReservationSummary(warehouseId);

    return summary as ReservationSummaryDto[];
  }

  /**
   * 예약 정합성 정리 (관리자용) — terminal FO 의 잔존 confirmed 예약을 대사 후 해제.
   */
  @RequirePermission('inventory.stock.adjust')
  @Post('reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '예약 정합성 정리',
    description: 'terminal FO(shipped/completed/canceled)에 남은 confirmed 예약(좀비)을 탐지·해제합니다.',
  })
  @ApiResponse({
    status: 200,
    description: '해제 결과',
    schema: {
      type: 'object',
      properties: {
        healedFos: { type: 'number', example: 2 },
        healedReservations: { type: 'number', example: 5 },
      },
    },
  })
  @ApiResponse({ status: 403, description: '재고 원장 조정 권한이 없습니다.' })
  async reconcileReservations(): Promise<{ healedFos: number; healedReservations: number }> {
    const result = await this.reconciliation.reconcileAndHeal();
    return { healedFos: result.healedFos, healedReservations: result.healedReservations };
  }
}
