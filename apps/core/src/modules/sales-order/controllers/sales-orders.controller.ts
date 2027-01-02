import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  ParseUUIDPipe,
  UnauthorizedException,
} from '@nestjs/common';
import { User, RequirePermission, PiiResponse, PiiWrite, type PiiResponseSpec } from '@app/authorization';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { ChannelCancelRequestService } from '../channel-cancel-request/channel-cancel-request.service';
import { SalesOrderSearchAccessService } from '../services/sales-order-search-access.service';
import { RelatedOrdersService } from '../related-orders/related-orders.service';
import { RelatedOrdersPageDto } from '../related-orders/related-orders.dto';
import { SalesOrdersService } from '../services/sales-orders.service';
import { SalesOrderShipmentOperationsService } from '../services/sales-order-shipment-operations.service';
import { SalesOrderAmendmentsService } from '../services/sales-order-amendments.service';
import { StoreSalesOrdersService } from '../services/store-sales-orders.service';
import { CreateSalesOrderDto } from '../dto/create-sales-order.dto';
import { actorNameOf, type TokenUser } from '../manual-order-input/manual-order-actor';
import { UpdateSalesOrderDto } from '../dto/update-sales-order.dto';
import { SalesOrderResponseDto } from '../dto/sales-order-response.dto';
import { DailyStatsQueryDto } from '../dto/daily-stats-query.dto';
import { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import { CreateBusinessLinkDto } from '../dto/create-business-link.dto';
import {
  CancelSalesOrderDto,
  CancelByIntentDto,
  PrintGateByIntentDto,
  RetryCancelSettlementDto,
} from '../dto/cancel-sales-order.dto';

type SearchUser = { id?: string; userId?: string; sub?: string; roles?: readonly string[] } | undefined;

const ORDER_LIST_PII: PiiResponseSpec = {
  fields: {
    'data[].customerName': 'name',
    'data[].customerEmail': 'email',
    'data[].customerPhone': 'phone',
    'data[].shippingAddress.recipientName': 'name',
    'data[].shippingAddress.phone': 'phone',
    'data[].shippingAddress.postalCode': 'postal',
    'data[].shippingAddress.roadAddress': 'address',
    'data[].shippingAddress.detailAddress': 'text',
    'data[].shippingAddress.deliveryNote': 'text',
    'data[].shippingAddress.personalCustomsCode': 'secret',
    'data[].shippingAddress.customsCode': 'secret',
    'data[].memo': 'text',
    'data[].entrancePassword': 'secret',
  },
  closedObjects: ['data[].shippingAddress'],
  subjects: [
    { path: 'data[].id', type: 'sales_order' },
    { path: 'data[].customerId', type: 'user' },
  ],
};

@ApiTags('Sales Orders')
@Controller('sales-orders')
export class SalesOrdersController {
  constructor(
    private readonly service: SalesOrdersService,
    private readonly amendments: SalesOrderAmendmentsService,
    private readonly storeSalesOrders: StoreSalesOrdersService,
    private readonly cancelRequests: ChannelCancelRequestService,
    private readonly shipmentOperations: SalesOrderShipmentOperationsService,
    private readonly searchAccess: SalesOrderSearchAccessService,
    private readonly relatedOrders: RelatedOrdersService,
  ) {}

  @RequirePermission('order.order.read')
  @Get(':id/related')
  @ApiOperation({ summary: '같은 회원 또는 주문자 연락처의 다른 주문' })
  @ApiResponse({ status: 200, type: RelatedOrdersPageDto })
  related(@Param('id', ParseUUIDPipe) id: string, @Query('cursor') cursor?: string) {
    return this.relatedOrders.page(id, cursor);
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      customerEmail: 'email',
      customerPhone: 'phone',
      'shippingAddress.recipientName': 'name',
      'shippingAddress.phone': 'phone',
      'shippingAddress.postalCode': 'postal',
      'shippingAddress.roadAddress': 'address',
      'shippingAddress.detailAddress': 'text',
      'shippingAddress.deliveryNote': 'text',
      'shippingAddress.personalCustomsCode': 'secret',
      'shippingAddress.customsCode': 'secret',
      memo: 'text',
      entrancePassword: 'secret',
    },
    closedObjects: ['shippingAddress'],
    subjects: [
      { path: 'id', type: 'sales_order' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('order.order.write')
  @Post()
  @ApiOperation({ summary: '관리자가 입력한 주문 생성 (수기·기타 채널, 저장과 함께 출고 대기)' })
  @ApiResponse({ status: 201, description: '판매 주문 생성 성공' })
  @ApiResponse({ status: 400, description: '잘못된 요청 데이터' })
  @ApiResponse({ status: 409, description: '같은 주문번호로 저장된 주문이 있음' })
  create(@Body() dto: CreateSalesOrderDto, @User() user?: TokenUser) {
    return this.service.createManual(dto, actorNameOf(user));
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      customerEmail: 'email',
      customerPhone: 'phone',
      'shippingAddress.recipientName': 'name',
      'shippingAddress.phone': 'phone',
      'shippingAddress.postalCode': 'postal',
      'shippingAddress.roadAddress': 'address',
      'shippingAddress.detailAddress': 'text',
      'shippingAddress.deliveryNote': 'text',
      'shippingAddress.personalCustomsCode': 'secret',
      'shippingAddress.customsCode': 'secret',
      memo: 'text',
      entrancePassword: 'secret',
    },
    closedObjects: ['shippingAddress'],
    subjects: [
      { path: 'id', type: 'sales_order' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @PiiWrite({ fields: ['customer.name', 'customer.email', 'customer.phone', 'shippingAddress', 'memo'] })
  @RequirePermission('order.order.write')
  @Patch(':id')
  @ApiOperation({ summary: '판매 주문 수정' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiResponse({ status: 200, description: '판매 주문 수정 성공' })
  update(@Param('id') id: string, @Body() dto: UpdateSalesOrderDto) {
    return this.service.update(id, dto);
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      customerEmail: 'email',
      customerPhone: 'phone',
      'shippingAddress.recipientName': 'name',
      'shippingAddress.phone': 'phone',
      'shippingAddress.postalCode': 'postal',
      'shippingAddress.roadAddress': 'address',
      'shippingAddress.detailAddress': 'text',
      'shippingAddress.deliveryNote': 'text',
      'shippingAddress.personalCustomsCode': 'secret',
      'shippingAddress.customsCode': 'secret',
      memo: 'text',
      entrancePassword: 'secret',
    },
    closedObjects: ['shippingAddress'],
    subjects: [
      { path: 'id', type: 'sales_order' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('order.order.write')
  @Post(':id/confirm')
  @ApiOperation({ summary: '판매 주문 확정' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  confirm(@Param('id') id: string) {
    return this.service.confirm(id);
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      customerEmail: 'email',
      customerPhone: 'phone',
      'shippingAddress.recipientName': 'name',
      'shippingAddress.phone': 'phone',
      'shippingAddress.postalCode': 'postal',
      'shippingAddress.roadAddress': 'address',
      'shippingAddress.detailAddress': 'text',
      'shippingAddress.deliveryNote': 'text',
      'shippingAddress.personalCustomsCode': 'secret',
      'shippingAddress.customsCode': 'secret',
      memo: 'text',
      entrancePassword: 'secret',
    },
    closedObjects: ['shippingAddress'],
    subjects: [
      { path: 'id', type: 'sales_order' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('order.order.cancel')
  @Post(':id/cancel')
  @ApiOperation({
    summary: '판매 주문 취소 (관리자 경로 — 채널 주문은 취소 요청, core 정산 주문은 환불 결정 대기, Wallet 미호출)',
  })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiResponse({ status: 200, description: '취소 성공. { status, refundStatus } 반환' })
  cancel(
    @Param('id') id: string,
    @Body() dto: CancelSalesOrderDto = {},
    @Headers('idempotency-key') idempotencyKey?: string,
    @User() user?: { userId?: string; id?: string; sub?: string; roles?: string[] },
  ) {
    const actorId = user?.userId ?? user?.id ?? user?.sub;
    if (!idempotencyKey?.trim()) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    if (!actorId) {
      throw new UnauthorizedException('Authenticated actor is required');
    }
    return this.storeSalesOrders.adminCancelRequest(id, {
      reasonCode: dto.reasonCode,
      ...(dto.requestChannel ? { requestChannel: dto.requestChannel } : {}),
      reasonDetail: dto.reasonDetail,
      lines: dto.lines,
      alreadyRefundedAmount: dto.alreadyRefundedAmount,
      fulfillmentCommandContext: {
        idempotencyKey: idempotencyKey.trim(),
        actorId,
        actorRoles: Array.isArray(user?.roles) ? user.roles : [],
      },
    });
  }

  @RequirePermission('order.order.cancel')
  @Post('cancel-by-intent')
  @ApiOperation({ summary: '환불 완료된 결제의 주문 취소 (재환불 없음) — Wallet 환불 승인 후 호출' })
  @ApiResponse({ status: 201, description: '{ status, skipped? } 반환' })
  cancelByIntent(@Body() dto: CancelByIntentDto) {
    return this.storeSalesOrders.cancelByWalletIntentAfterRefund(dto.intentId, {
      reasonCode: dto.reasonCode,
      amount: dto.amount,
    });
  }

  @RequirePermission('payment.refund.execute')
  @Post('print-gate-by-intent')
  @HttpCode(200)
  @ApiOperation({ summary: '무통장 환불 승인 전 확인 — 살아 있는 인쇄 줄이 있으면 409 PRINT_NEEDS_PARTIAL_CANCEL' })
  @ApiResponse({ status: 200, description: '{ ok: true } — 인쇄 줄이 없거나 모두 취소됨' })
  @ApiResponse({ status: 409, description: '인쇄 상품이 있는 주문 — 승인하지 말고 부분 취소로 처리' })
  printGateByIntent(@Body() dto: PrintGateByIntentDto) {
    return this.storeSalesOrders.printGateByWalletIntent(dto.walletIntentId);
  }

  @RequirePermission('payment.payment.read')
  @Get('print-status-by-intent/:walletIntentId')
  @ApiOperation({
    summary: '결제의 주문에 와우프레스로 제작이 접수됐을 수 있는 인쇄 줄이 있는가 — 결제 상세 환불 제한 판단',
  })
  @ApiResponse({ status: 200, description: '{ hasActivePrint } — 주문·인쇄 줄이 없으면 false' })
  printStatusByIntent(@Param('walletIntentId') walletIntentId: string) {
    return this.storeSalesOrders.printStatusByWalletIntent(walletIntentId);
  }

  @RequirePermission('payment.refund.execute')
  @Post(':id/cancel-request/:requestId/retry')
  @ApiOperation({
    summary: '채널 취소 정산 다시 시도 — 환불 지연·거절인 요청에 같은 requestId 로 명령을 다시 낸다(#1016 36번 재설계)',
  })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiParam({ name: 'requestId', description: '취소 요청 ID' })
  retryCancelSettlement(
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() dto: RetryCancelSettlementDto = {},
  ) {
    return this.cancelRequests.retrySettlement(id, requestId, { alreadyRefundedAmount: dto.alreadyRefundedAmount });
  }

  @RequirePermission('payment.refund.execute')
  @Post(':id/cancel-request/:requestId/manual-refund')
  @ApiOperation({
    summary: '채널 취소를 계좌 송금으로 환불 — wallet 에 송금 대기 행을 만든다. 송금 뒤 결제 상세에서 완료 처리',
  })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiParam({ name: 'requestId', description: '취소 요청 ID' })
  manualRefundCancelSettlement(@Param('id') id: string, @Param('requestId') requestId: string) {
    return this.cancelRequests.switchToManualRefund(id, requestId);
  }

  @RequirePermission('order.order.write')
  @Post(':id/business-links')
  @ApiOperation({ summary: '판매 주문 업무 연결 생성' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiResponse({ status: 201, description: '업무 연결 생성 성공' })
  createBusinessLink(@Param('id') id: string, @Body() dto: CreateBusinessLinkDto) {
    return this.service.createBusinessLink(id, dto);
  }

  @PiiResponse({
    fields: {
      '[].deltas[].before': 'redact',
      '[].deltas[].after': 'redact',
    },
    subjects: [
      { path: '[].id', type: 'sales_order_amendment' },
      { param: 'id', type: 'sales_order' },
    ],
  })
  @RequirePermission('order.order.read')
  @Get(':id/amendments')
  @ApiOperation({ summary: '판매 주문 정정 목록 조회' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  listAmendments(@Param('id') id: string) {
    return this.amendments.listForSalesOrder(id);
  }

  @RequirePermission('order.order.read')
  @Get('stats/daily')
  @ApiOperation({
    summary: '일별 주문처리 현황',
    description: '주문일(KST) 기준 일별 상태별 건수와 교환·반품 접수 건수',
  })
  getDailyStatusStats(@Query() query: DailyStatsQueryDto) {
    return this.service.getDailyStatusStats(query.from, query.to);
  }

  @RequirePermission('order.order.read')
  @Get('stats')
  @ApiOperation({ summary: '주문 현황 통계', description: '최근 14일 주문 현황 통계를 조회합니다.' })
  getStats() {
    return this.service.getStats();
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      customerEmail: 'email',
      customerPhone: 'phone',
      'shippingAddress.recipientName': 'name',
      'shippingAddress.phone': 'phone',
      'shippingAddress.postalCode': 'postal',
      'shippingAddress.roadAddress': 'address',
      'shippingAddress.detailAddress': 'text',
      'shippingAddress.deliveryNote': 'text',
      'shippingAddress.personalCustomsCode': 'secret',
      'shippingAddress.customsCode': 'secret',
      memo: 'text',
      entrancePassword: 'secret',
    },
    closedObjects: ['shippingAddress'],
    subjects: [
      { path: 'id', type: 'sales_order' },
      { path: 'customerId', type: 'user' },
    ],
    reveal: true,
  })
  @RequirePermission('order.order.read')
  @Get(':id')
  @ApiOperation({ summary: '판매 주문 단건 조회' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  @ApiResponse({ status: 200, description: '조회 성공', type: SalesOrderResponseDto })
  getOne(@Param('id') id: string) {
    return this.service.getOne(id);
  }

  @PiiResponse({
    fields: { 'items[].reason': 'text', 'items[].note': 'text' },
    subjects: [{ path: 'salesOrderId', type: 'sales_order' }],
    reveal: true,
  })
  @RequirePermission('order.order.read')
  @Get(':id/shipment-operations')
  @ApiOperation({ summary: '주문의 상자 작업 이력(사유·요청 경로·메모·처리자)' })
  @ApiParam({ name: 'id', description: '판매 주문 ID' })
  shipmentOperationHistory(@Param('id') id: string) {
    return this.shipmentOperations.list(id);
  }

  @PiiResponse(ORDER_LIST_PII)
  @RequirePermission('order.order.read')
  @Get()
  @ApiOperation({ summary: '판매 주문 목록 조회' })
  @ApiResponse({ status: 200, description: '목록 조회 성공', type: [SalesOrderResponseDto] })
  list(@Query() query: SalesOrderFilterDto, @User() user: SearchUser) {
    return this.searchAccess.list(query, user, 'get');
  }

  @PiiResponse(ORDER_LIST_PII)
  @RequirePermission('order.order.read')
  @Post('search')
  @HttpCode(200)
  @ApiOperation({ summary: 'CS 주문 검색 (검색어를 URL에 남기지 않음)' })
  @ApiResponse({ status: 200, description: '검색 성공', type: [SalesOrderResponseDto] })
  search(@Body() query: SalesOrderFilterDto, @User() user: SearchUser) {
    return this.searchAccess.list(query, user, 'post');
  }
}
