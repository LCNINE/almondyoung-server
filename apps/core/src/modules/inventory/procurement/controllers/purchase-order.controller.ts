import {
  WarehouseActor,
  warehouseActorId,
  warehouseOperationContext,
} from '../../core/services/warehouse-operation-contract';
import {
  Controller,
  Post,
  Get,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  HttpCode,
  Headers,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery, ApiParam } from '@nestjs/swagger';
import { User, RequirePermission } from '@app/authorization';
import { PurchaseOrderService } from '../services/purchase-order.service';
import { PurchaseOrderCartService } from '../services/purchase-order-cart.service';
import {
  CreatePurchaseOrderDto,
  UpdatePurchaseOrderLinesDto,
  AddToCartDto,
  UpdateCartItemDto,
  CreatePurchaseOrderFromCartDto,
  PurchaseOrderResponse,
  CartItemResponse,
  PurchaseOrderStatus,
  PurchaseOrderType,
} from '../dto/purchase-order.dto';
import {
  PurchaseOrderInspectionDto,
  PurchaseOrderListResponseDto,
  PurchaseOrderResponseDto,
} from '../dto/purchase-order/purchase-order-response.dto';
import { OrderPurchaseOrderLineDto, MarkLineUnavailableDto } from '../dto/purchase-order/execute-line.dto';
import { CancelPurchaseOrderDto } from '../dto/purchase-order/cancel-purchase-order.dto';
import {
  CancelPurchaseOrderReceiptLineDto,
  InspectPurchaseOrderDto,
  PurchaseOrderInspectionResultDto,
  PurchaseOrderReceiptCancelResponseDto,
  PurchaseOrderReceiptResponseDto,
  ReceivePurchaseOrderDto,
  ShortClosePurchaseOrderLineDto,
  SupplierNotificationDto,
  UpdateLineExpectedArrivalDto,
} from '../dto/purchase-order/receiving.dto';

interface JwtPayload {
  userId: string;
  email: string;
  roles: string[];
}

@ApiTags('Purchase Orders')
@Controller('purchase-orders')
export class PurchaseOrderController {
  constructor(
    private readonly purchaseOrderService: PurchaseOrderService,
    private readonly cartService: PurchaseOrderCartService,
  ) {}

  // ========== 발주 관리 ==========

  @RequirePermission('inventory.master.write')
  @Post()
  @ApiOperation({ summary: '발주 생성' })
  @ApiResponse({
    status: 201,
    description: '발주가 성공적으로 생성됨',
    type: PurchaseOrderResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createPurchaseOrder(@Body() createDto: CreatePurchaseOrderDto): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.createPurchaseOrder(createDto);
  }

  @RequirePermission('inventory.master.write')
  @Post('from-cart')
  @ApiOperation({ summary: '장바구니에서 발주 생성' })
  @ApiResponse({
    status: 201,
    description: '장바구니 아이템들로부터 발주가 생성됨',
    type: PurchaseOrderResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createPurchaseOrderFromCart(
    @Body() createDto: CreatePurchaseOrderFromCartDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.createPurchaseOrderFromCart(createDto, user.userId);
  }

  @RequirePermission('inventory.master.read')
  @Get()
  @ApiOperation({ summary: '발주 목록 조회' })
  @ApiQuery({ name: 'status', enum: PurchaseOrderStatus, required: false })
  @ApiQuery({ name: 'type', enum: PurchaseOrderType, required: false })
  @ApiQuery({
    name: 'limit',
    type: Number,
    required: false,
    description: '조회 개수 (기본: 50)',
  })
  @ApiQuery({
    name: 'offset',
    type: Number,
    required: false,
    description: '오프셋 (기본: 0)',
  })
  @ApiQuery({ name: 'hasDiscrepancy', type: Boolean, required: false, description: 'true 면 검수 차이가 있는 발주만' })
  @ApiResponse({ status: 200, description: '발주 목록과 조건에 맞는 전체 건수', type: PurchaseOrderListResponseDto })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async getPurchaseOrders(
    @Query('status') status?: PurchaseOrderStatus,
    @Query('type') type?: PurchaseOrderType,
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
    @Query('hasDiscrepancy') hasDiscrepancy?: string,
  ): Promise<{ data: PurchaseOrderResponse[]; total: number }> {
    return this.purchaseOrderService.getPurchaseOrders(
      status,
      type,
      limit,
      offset,
      undefined,
      hasDiscrepancy === 'true',
    );
  }

  // ========== 발주대기리스트 (Cart) 관리 ==========

  @RequirePermission('inventory.master.write')
  @Post('cart')
  @ApiOperation({ summary: '발주대기리스트에 아이템 추가' })
  @ApiResponse({
    status: 201,
    description: '아이템이 발주대기리스트에 추가됨',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async addToCart(@Body() addDto: AddToCartDto, @User() user: JwtPayload): Promise<CartItemResponse> {
    return this.cartService.addToCart(addDto, user.userId);
  }

  @RequirePermission('inventory.master.read')
  @Get('cart')
  @ApiOperation({ summary: '발주대기리스트 조회' })
  @ApiQuery({ name: 'type', enum: PurchaseOrderType, required: false })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async getCartItems(
    @Query('type') type: PurchaseOrderType | undefined,
    @User() user: JwtPayload,
  ): Promise<CartItemResponse[]> {
    return this.cartService.getCartItems(type, user.userId);
  }

  @RequirePermission('inventory.master.write')
  @Put('cart/:itemId')
  @ApiOperation({ summary: '발주대기리스트 아이템 수정' })
  @ApiResponse({
    status: 200,
    description: '아이템이 성공적으로 수정됨',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async updateCartItem(
    @Param('itemId') itemId: string,
    @Body() updateDto: UpdateCartItemDto,
    @User() user: JwtPayload,
  ): Promise<CartItemResponse> {
    return this.cartService.updateCartItem(itemId, user.userId, updateDto);
  }

  @RequirePermission('inventory.master.write')
  @Delete('cart/:itemId')
  @ApiOperation({ summary: '발주대기리스트에서 아이템 제거' })
  @ApiResponse({
    status: 204,
    description: '아이템이 성공적으로 제거됨',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeFromCart(@Param('itemId') itemId: string, @User() user: JwtPayload): Promise<void> {
    return this.cartService.removeFromCart(itemId, user.userId);
  }

  @RequirePermission('inventory.master.write')
  @Delete('cart')
  @ApiOperation({ summary: '발주대기리스트 비우기' })
  @ApiQuery({ name: 'type', enum: PurchaseOrderType, required: false })
  @ApiResponse({
    status: 204,
    description: '발주대기리스트가 성공적으로 비워짐',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearCart(@Query('type') type: PurchaseOrderType | undefined, @User() user: JwtPayload): Promise<void> {
    return this.cartService.clearCart(type, user.userId);
  }

  // ========== 발주 상세 조회 및 관리 (동적 라우트) ==========

  @RequirePermission('inventory.master.read')
  @Get(':id')
  @ApiOperation({ summary: '발주 상세 조회' })
  @ApiResponse({
    status: 200,
    description: '발주 정보가 성공적으로 조회됨',
    type: PurchaseOrderResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '발주를 찾을 수 없음',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async getPurchaseOrderById(@Param('id') id: string): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.getPurchaseOrderById(id);
  }

  @RequirePermission('inventory.master.write')
  @Put(':id/lines')
  @ApiOperation({ summary: '발주 라인 수정 (created/confirmed 상태)' })
  @ApiResponse({
    status: 200,
    description: '발주 라인이 성공적으로 수정됨',
    type: PurchaseOrderResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async updatePurchaseOrderLines(
    @Param('id') id: string,
    @Body() updateDto: UpdatePurchaseOrderLinesDto,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.updatePurchaseOrderLines(id, updateDto);
  }

  // ========== 라인 실행 (하나씩 실제로 발주) ==========
  // 경로 순서: 위의 @Get(':id') 와 세그먼트 수가 달라 충돌하지 않는다.

  @RequirePermission('inventory.master.write')
  @Post(':poId/lines/:skuId/order')
  @ApiOperation({ summary: '발주 라인 실행 (실제로 발주함)' })
  @ApiParam({ name: 'poId', description: '발주 ID' })
  @ApiParam({ name: 'skuId', description: 'SKU ID — 라인 주소' })
  @ApiResponse({ status: 200, description: '라인이 실행됨', type: PurchaseOrderResponseDto })
  @ApiResponse({ status: 409, description: '이미 종결된 라인' })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  @HttpCode(HttpStatus.OK)
  async orderLine(
    @Param('poId') poId: string,
    @Param('skuId') skuId: string,
    @Body() dto: OrderPurchaseOrderLineDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.orderLine(poId, skuId, dto, user.userId);
  }

  @RequirePermission('inventory.master.write')
  @Post(':poId/lines/:skuId/unavailable')
  @ApiOperation({ summary: '발주 라인 종결 (끝내 발주 못 함)' })
  @ApiParam({ name: 'poId', description: '발주 ID' })
  @ApiParam({ name: 'skuId', description: 'SKU ID — 라인 주소' })
  @ApiResponse({ status: 200, description: '라인이 종결됨', type: PurchaseOrderResponseDto })
  @ApiResponse({ status: 409, description: '이미 종결된 라인' })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  @HttpCode(HttpStatus.OK)
  async markLineUnavailable(
    @Param('poId') poId: string,
    @Param('skuId') skuId: string,
    @Body() dto: MarkLineUnavailableDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.markLineUnavailable(poId, skuId, dto, user.userId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post(':poId/receipts')
  @ApiOperation({ summary: '발주 수령 — 한 회차에 여러 SKU. 멱등키 필수' })
  @ApiResponse({ status: 201, type: PurchaseOrderReceiptResponseDto })
  @ApiResponse({ status: 409, description: '취소된 발주 · 주문 전/불가/전량 입고/잔량 포기 품목 · 남은 수량 초과' })
  async receive(
    @Param('poId') poId: string,
    @Body() dto: ReceivePurchaseOrderDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<PurchaseOrderReceiptResponseDto> {
    return this.purchaseOrderService.receive(poId, dto, undefined, warehouseOperationContext(dto, user, headerKey));
  }

  @RequirePermission('inventory.stock.operate')
  @Post(':poId/inspections')
  @ApiOperation({ summary: '발주 입고 검수 확정 — 센 수량과 차이 사유를 한 번에. 멱등키 필수' })
  @ApiResponse({ status: 201, type: PurchaseOrderInspectionResultDto })
  @ApiResponse({ status: 400, description: '차이 사유 없음·남은 수량 변동·창고 불일치' })
  @ApiResponse({ status: 409, description: '취소된 발주 · 주문 전/불가/전량 입고/잔량 포기 품목' })
  async inspect(
    @Param('poId') poId: string,
    @Body() dto: InspectPurchaseOrderDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<PurchaseOrderInspectionResultDto> {
    return this.purchaseOrderService.inspect(poId, dto, undefined, warehouseOperationContext(dto, user, headerKey));
  }

  @RequirePermission('inventory.master.read')
  @Get(':poId/inspections')
  @ApiOperation({ summary: '발주 검수 기록과 차이 — 최신 먼저' })
  @ApiResponse({ status: 200, type: [PurchaseOrderInspectionDto] })
  async getInspections(@Param('poId') poId: string): Promise<PurchaseOrderInspectionDto[]> {
    return this.purchaseOrderService.getInspections(poId);
  }

  @RequirePermission('inventory.master.write')
  @Patch('inspections/:inspectionId/supplier-notification')
  @ApiOperation({ summary: '검수 차이를 발주처에 전달함으로 표시하거나 되돌린다' })
  @ApiResponse({ status: 200, type: PurchaseOrderInspectionDto })
  async setSupplierNotification(
    @Param('inspectionId') inspectionId: string,
    @Body() dto: SupplierNotificationDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderInspectionDto> {
    return this.purchaseOrderService.setSupplierNotified(inspectionId, dto.notified, user.userId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('receipt-lines/:receiptLineId/cancel')
  @ApiOperation({ summary: '발주 수령 취소: 원위치에 남은 만큼. 수량이 없으면 적치·회송 전인 줄 전체' })
  @ApiResponse({ status: 200, type: PurchaseOrderReceiptCancelResponseDto })
  @HttpCode(HttpStatus.OK)
  async cancelReceiptLine(
    @Param('receiptLineId') receiptLineId: string,
    @Body() dto: CancelPurchaseOrderReceiptLineDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<PurchaseOrderReceiptCancelResponseDto> {
    return this.purchaseOrderService.cancelReceiptLine(
      receiptLineId,
      dto,
      undefined,
      warehouseOperationContext(dto, user, headerKey) ?? warehouseActorId(user),
    );
  }

  @RequirePermission('inventory.master.write')
  @Post(':poId/lines/:skuId/short-close')
  @ApiOperation({ summary: '잔량 포기 — 남은 수량이 있는 실발주 라인' })
  @ApiResponse({ status: 200, type: PurchaseOrderResponseDto })
  @HttpCode(HttpStatus.OK)
  async shortCloseLine(
    @Param('poId') poId: string,
    @Param('skuId') skuId: string,
    @Body() dto: ShortClosePurchaseOrderLineDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.shortCloseLine(poId, skuId, dto, user.userId);
  }

  @RequirePermission('inventory.master.write')
  @Patch(':poId/lines/:skuId/expected-arrival')
  @ApiOperation({ summary: '라인 도착예정일 수정 — YYYY-MM-DD 또는 null' })
  @ApiResponse({ status: 200, type: PurchaseOrderResponseDto })
  async updateLineExpectedArrival(
    @Param('poId') poId: string,
    @Param('skuId') skuId: string,
    @Body() dto: UpdateLineExpectedArrivalDto,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.updateLineExpectedArrival(poId, skuId, dto);
  }

  @RequirePermission('inventory.master.write')
  @Post(':id/cancel')
  @ApiOperation({ summary: '발주 취소 (입고 전에만)' })
  @ApiParam({ name: 'id', description: '발주 ID' })
  @ApiResponse({ status: 200, description: '발주가 취소됨', type: PurchaseOrderResponseDto })
  @ApiResponse({ status: 409, description: '이미 종결됐거나 입고가 있는 발주' })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  @HttpCode(HttpStatus.OK)
  async cancelPurchaseOrder(
    @Param('id') id: string,
    @Body() dto: CancelPurchaseOrderDto,
    @User() user: JwtPayload,
  ): Promise<PurchaseOrderResponse> {
    return this.purchaseOrderService.cancelPurchaseOrder(id, dto, user.userId);
  }
}
