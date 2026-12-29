import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PermissionCheckpoints, PiiResponse, RequirePermission, User } from '@app/authorization';
import { ApiOkResponsePaginated } from '../../shared/decorators/api-paginated-response.decorator';
import { PaginatedResponseDto } from '../../shared/dto';
import { warehouseActorId, type WarehouseActor } from '../../core/services/warehouse-operation-contract';
import { CurrentStockDto } from '../dto/current-stock.dto';
import { GetStockQueryDto } from '../dto/get-stock-query.dto';
import { GetStockSummaryListQueryDto, StockSummaryListItemDto } from '../dto/stock-summary-list.dto';
import { SkuStockSummaryDto } from '../dto/sku-stock-summary.dto';
import {
  LocationContentsDto,
  LocationHistoryDto,
  ReturnZoneGoodsDto,
  ShelfOccupantsDto,
  WarehouseShelvesDto,
} from '../dto/location-contents.dto';
import { InboundPipelineResponseDto } from '../dto/inbound-pipeline.dto';
import { ExpectedArrivalsResponseDto } from '../dto/expected-arrivals.dto';
import { StockProjectionService } from '../services/stock-projection.service';
import {
  GetStockSummaryByGroupQueryDto,
  StockSummaryByGroupResponseDto,
  StockSummarySuppliersResponseDto,
} from '../dto/stock-summary-by-group.dto';
import { UnshippedOrdersResponseDto } from '../dto/unshipped-orders.dto';
import { StockEventEditListQueryDto, StockEventEditListResponseDto } from '../dto/stock-event-edit-list.dto';
import { CancelStockEventDto, StockEventListQueryDto, StockEventListResponseDto } from '../dto/stock-event-list.dto';

type AuthenticatedUser = { roles?: readonly string[] } | undefined;

const EXPECTED_ARRIVAL_INCLUDES: readonly string[] = ['inbound_shipment'];

// skuIds 는 쉼표 구분 문자열도 받아서 데코레이터 파이프를 걸 수 없다 — 분해한 뒤
// 원소마다 같은 파이프를 태워 warehouseId 와 판정 기준을 하나로 유지한다.
// class-validator 의 isUUID 를 쓰지 않는 이유: 그쪽은 RFC-4122 version/variant 니블까지
// 보므로 기본 창고 id(`00000000-0000-0000-0000-000000000001`) 같은 Postgres 가 받는
// UUID 를 거부한다. ParseUUIDPipe 의 기본값('all')은 Postgres 와 같은 범위를 받는다.
const SKU_ID_PIPE = new ParseUUIDPipe();

@ApiTags('Inventory')
@Controller('inventory')
export class StockProjectionController {
  constructor(
    private readonly stockProjection: StockProjectionService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @RequirePermission('inventory.stock.read')
  @Get('/stocks')
  @ApiOperation({
    summary: '재고 현황 조회 (창고별 논리적 재고)',
    description:
      '창고별 SKU 재고 현황을 조회합니다. 물리적 재고(onHand, defective, inTransfer)와 논리적 상태(reserved, available, inboundPending)를 포함합니다.',
  })
  @ApiQuery({ name: 'warehouseId', required: true, description: '창고 ID (필수)' })
  @ApiQuery({ name: 'skuId', required: false, description: 'SKU ID 필터' })
  @ApiOkResponsePaginated(CurrentStockDto)
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getCurrentStock(@Query() query: GetStockQueryDto): Promise<PaginatedResponseDto<CurrentStockDto>> {
    return this.stockProjection.getCurrentStock(query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/summary')
  @ApiOperation({
    summary: '재고 요약 목록 조회 (SKU × 창고)',
    description: 'SKU·창고별 재고 요약 목록을 조회합니다. 재고 움직임이 전혀 없는 SKU × 창고 조합은 제외됩니다.',
  })
  @ApiQuery({ name: 'skuId', required: false, description: 'SKU ID 필터' })
  @ApiQuery({ name: 'warehouseId', required: false, description: '창고 ID 필터' })
  @ApiQuery({ name: 'search', required: false, description: 'SKU 이름 검색어 (부분일치)' })
  @ApiQuery({
    name: 'quantityState',
    required: false,
    enum: ['out_of_stock', 'reserved', 'inbound_pending', 'outbound_pending'],
    description: '운영 재고 상태 필터',
  })
  @ApiOkResponsePaginated(StockSummaryListItemDto)
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listStockSummaries(
    @Query() query: GetStockSummaryListQueryDto,
  ): Promise<PaginatedResponseDto<StockSummaryListItemDto>> {
    return this.stockProjection.listStockSummaries(query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/summary/by-group')
  @ApiOperation({
    summary: '상품 그룹별 재고 현황',
    description: '그룹 단위 필터·페이지 처리 후 해당 그룹의 SKU × 창고 행을 반환합니다. limit과 total은 그룹 수입니다.',
  })
  @ApiResponse({ status: 200, type: StockSummaryByGroupResponseDto })
  async listStockSummariesByGroup(
    @Query() query: GetStockSummaryByGroupQueryDto,
    @User() user: AuthenticatedUser,
  ): Promise<StockSummaryByGroupResponseDto> {
    const includeCost = this.checkpoints.check('stock_summary.cost_read', { roles: user?.roles ?? [] }, [
      'inventory.cost.read',
    ]);

    return this.stockProjection.listStockSummariesByGroup(query, { includeCost });
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/summary/suppliers')
  @ApiOperation({ summary: '재고 목록 공급처 선택지 — SKU 에 연결된 공급처만, 이름순' })
  @ApiResponse({ status: 200, type: StockSummarySuppliersResponseDto })
  async listStockSummarySuppliers(): Promise<StockSummarySuppliersResponseDto> {
    return this.stockProjection.listStockSummarySuppliers();
  }

  @RequirePermission('inventory.stock.read')
  @PiiResponse({
    fields: { 'items[].customerName': 'name' },
    subjects: [{ path: 'items[].salesOrderId', type: 'sales_order' }],
  })
  @Get('stocks/sku/:skuId/warehouse/:warehouseId/unshipped-orders')
  @ApiOperation({ summary: 'SKU·창고별 미발송 내역 (주문일 오래된 순, 같은 날짜는 FOI ID 순)' })
  @ApiParam({ name: 'skuId', description: 'SKU ID' })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiResponse({ status: 200, type: UnshippedOrdersResponseDto })
  async listUnshippedOrders(
    @Param('skuId', new ParseUUIDPipe()) skuId: string,
    @Param('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ): Promise<UnshippedOrdersResponseDto> {
    return this.stockProjection.listUnshippedOrders(skuId, warehouseId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/sku/:skuId/total')
  @ApiOperation({ summary: 'SKU별 총 재고 조회 (모든 창고 합계)' })
  @ApiResponse({
    status: 200,
    description: 'SKU의 총 재고 정보를 반환합니다.',
    schema: {
      type: 'object',
      properties: {
        skuId: { type: 'string' },
        totalRealQuantity: { type: 'number' },
        totalReservedQuantity: { type: 'number' },
        totalAvailableQuantity: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getTotalStockBySku(@Param('skuId') skuId: string) {
    return this.stockProjection.getTotalBySku(skuId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/sku/:skuId/warehouse/:warehouseId')
  @ApiOperation({ summary: 'SKU별 특정 창고 재고 상세 조회' })
  @ApiParam({ name: 'skuId', description: 'SKU ID' })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getStockBySkuAndWarehouse(@Param('skuId') skuId: string, @Param('warehouseId') warehouseId: string) {
    return this.stockProjection.getBySkuAndWarehouse(skuId, warehouseId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/location/:locationId')
  @ApiOperation({ summary: '로케이션 내용물 조회 (SKU·상태·수량)' })
  @ApiParam({ name: 'locationId', description: '로케이션 ID' })
  @ApiResponse({ status: 200, type: LocationContentsDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getLocationContents(@Param('locationId') locationId: string): Promise<LocationContentsDto> {
    return this.stockProjection.getLocationContents(locationId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/location/:locationId/history')
  @ApiOperation({ summary: '선반의 최근 재고 변동 (들어옴 +, 나감 -)' })
  @ApiParam({ name: 'locationId', description: '로케이션 ID' })
  @ApiQuery({ name: 'limit', required: false, description: '1~100, 기본 20' })
  @ApiResponse({ status: 200, type: LocationHistoryDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getLocationHistory(
    @Param('locationId', new ParseUUIDPipe()) locationId: string,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ): Promise<LocationHistoryDto> {
    if (limit < 1 || limit > 100) throw new BadRequestException('limit 은 1~100 이어야 합니다');

    return this.stockProjection.getLocationHistory(locationId, limit);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/return-zone')
  @ApiOperation({ summary: '반품 기본존에 남은 양품 (선반으로 옮길 것)' })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiResponse({ status: 200, type: ReturnZoneGoodsDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getReturnZoneGoods(
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ): Promise<ReturnZoneGoodsDto> {
    return this.stockProjection.getReturnZoneGoods(warehouseId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/shelves')
  @ApiOperation({
    summary: '창고의 선반마다 재고 종류 수·합계·상품 이름 (빈 선반 포함, 사용 중지 선반은 재고가 있을 때만)',
  })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiResponse({ status: 200, type: WarehouseShelvesDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getWarehouseShelves(
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ): Promise<WarehouseShelvesDto> {
    return this.stockProjection.getWarehouseShelves(warehouseId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/shelf-occupants')
  @ApiOperation({ summary: '선반마다 재고가 있거나 자리가 정해진 상품 (쓰는 선반만, 번호 순 100개까지)' })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiQuery({ name: 'locationId', required: false, description: '이 선반 하나만' })
  @ApiQuery({ name: 'search', required: false, description: '번호에 이 글자가 든 선반만' })
  @ApiResponse({ status: 200, type: ShelfOccupantsDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getShelfOccupants(
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
    @Query('locationId', new ParseUUIDPipe({ optional: true })) locationId?: string,
    @Query('search') search?: string,
  ): Promise<ShelfOccupantsDto> {
    return this.stockProjection.getShelfOccupants({
      warehouseId,
      locationIds: locationId ? [locationId] : undefined,
      search,
    });
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/inbound-pipeline')
  @ApiOperation({
    summary: '공급 파이프라인 조회 (발주 잔량 · 이동 대기 · 이동 중)',
    description:
      '판매 창고 관점에서 언제 몇 개가 들어오는지를 3단계로 냅니다. ①발주 잔량(비판매 창고 입고 예정) ②이동 대기(비판매 창고 보유, 미선적) ③이동 중(선적 후 미도착). ②는 판매가능수량에도 입고예정에도 잡히지 않는 구간이라 빼면 중복 발주가 납니다. ' +
      '【범위 주의】③만 warehouseId 로 좁혀집니다. ①②는 비판매 창고 전체의 합이며 대상 창고로 좁혀지지 않습니다 — 판매 창고가 하나(부천)라는 전제 위에서만 이 창고의 예정 물량과 같습니다. ' +
      '판매 창고가 둘 이상이 되면 ①②는 모든 판매 창고에 같은 수량이 중복 표시되므로, 이 값을 창고별 "총 입고 예정"으로 그리거나 합산하면 안 됩니다.',
  })
  @ApiQuery({ name: 'warehouseId', required: true, description: '도착(판매) 창고 ID' })
  @ApiQuery({ name: 'skuIds', required: true, description: 'SKU ID 목록 (쉼표 구분 또는 반복 파라미터)' })
  @ApiResponse({ status: 200, type: InboundPipelineResponseDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getInboundPipeline(
    // UUID 형식은 파이프에서 막는다 — 그냥 통과시키면 Postgres 가 22P02 로 터져
    // 입력 오류가 500 이 된다. 파이프는 값이 없을 때도 400 을 낸다.
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
    @Query('skuIds') skuIds?: string | string[],
  ): Promise<InboundPipelineResponseDto> {
    const ids = (Array.isArray(skuIds) ? skuIds : (skuIds ?? '').split(','))
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    if (ids.length === 0) throw new BadRequestException('skuIds is required');
    for (const id of ids) {
      await SKU_ID_PIPE.transform(id, { type: 'query', data: 'skuIds' });
    }

    return this.stockProjection.getInboundPipeline({ skuIds: ids, toWarehouseId: warehouseId });
  }

  @RequirePermission('inventory.stock.read')
  @Get('/expected-arrivals')
  @ApiOperation({
    summary: '입고 대기 목록 — 남은 수량이 있는 문서(지금은 발주)별 묶음',
    description: '옛 GET /inbound/pending 을 대체한다(PR-B).',
  })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiQuery({
    name: 'include',
    required: false,
    description:
      '쉼표 목록. 지금 아는 값: inbound_shipment(열린 선적을 문서로 더한다). 없으면 발주만 — 옛 앱은 모든 줄을 발주 화면으로 잇는다.',
  })
  @ApiResponse({ status: 200, type: ExpectedArrivalsResponseDto })
  async listExpectedArrivals(
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
    @Query('include') include?: string | string[],
  ): Promise<ExpectedArrivalsResponseDto> {
    // 반복 파라미터(?include=a&include=b)도 받는다. 모르는 값은 무시한다(앞으로 값이 늘어도 옛 서버가 400 을 내지 않게).
    const values = [include ?? []]
      .flat()
      .flatMap((v) => v.split(','))
      .map((v) => v.trim())
      .filter((v) => EXPECTED_ARRIVAL_INCLUDES.includes(v));
    return this.stockProjection.listExpectedArrivals(warehouseId, {
      includeShipments: values.includes('inbound_shipment'),
    });
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/history')
  @ApiOperation({ summary: '재고 이벤트 이력 조회 (SKU, 창고, 기간 기준)' })
  @ApiQuery({ name: 'skuId', required: true, description: '조회할 SKU ID (UUID 형식)' })
  @ApiQuery({ name: 'warehouseId', required: false, description: '조회할 창고 ID (UUID 형식)' })
  @ApiQuery({ name: 'startDate', required: false, description: '조회 시작일 (YYYY-MM-DD)' })
  @ApiQuery({ name: 'endDate', required: false, description: '조회 종료일 (YYYY-MM-DD)' })
  @ApiResponse({ status: 200, description: '재고 이벤트 이력 목록을 반환합니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getStockHistory(
    @Query('skuId') skuId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.stockProjection.getHistory(skuId, warehouseId, startDate, endDate);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/events')
  @ApiOperation({ summary: '입출고 기록 목록 (남은 수량 기준, 최신순 쪽 나눔, 조건 전체의 합계)' })
  @ApiResponse({ status: 200, type: StockEventListResponseDto })
  @ApiResponse({ status: 400, description: '입출고일이나 입력일시 중 하나는 있어야 하고, 기간은 각각 92일까지' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listWarehouseEvents(
    @Query() query: StockEventListQueryDto,
    @User() user: AuthenticatedUser,
  ): Promise<StockEventListResponseDto> {
    return this.stockProjection.listWarehouseEvents(query, { includeCost: this.canReadEventCost(user) });
  }

  @RequirePermission('inventory.stock.read')
  @Get('/stocks/event-edits')
  @ApiOperation({ summary: '수정된·삭제된 입출고 기록 목록 (최신순 쪽 나눔)' })
  @ApiResponse({ status: 200, type: StockEventEditListResponseDto })
  @ApiResponse({ status: 400, description: '종류가 없거나 기간이 92일을 넘어요' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listStockEventEdits(
    @Query() query: StockEventEditListQueryDto,
    @User() user: AuthenticatedUser,
  ): Promise<StockEventEditListResponseDto> {
    return this.stockProjection.listStockEventEdits(query, { includeCost: this.canReadEventCost(user) });
  }

  @RequirePermission('inventory.stock.adjust')
  @Delete('/stocks/events/:eventId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '재고 이벤트 취소 (반대 이벤트 생성)' })
  @ApiParam({ name: 'eventId', description: '취소할 이벤트 ID' })
  @ApiResponse({ status: 204, description: '이벤트가 성공적으로 취소되었습니다.' })
  @ApiResponse({ status: 400, description: '이벤트 ID 형식이 올바르지 않습니다.' })
  @ApiResponse({ status: 403, description: '재고 원장 조정 권한이 없습니다.' })
  @ApiResponse({ status: 409, description: '입고·적치·고친 기록·취소 기록이거나, 화면을 연 뒤 누가 고친 기록' })
  async cancelStockEvent(
    @Param('eventId', new ParseUUIDPipe()) eventId: string,
    @Body() dto: CancelStockEventDto,
    @User() user?: WarehouseActor,
  ) {
    await this.stockProjection.cancelEvent(eventId, dto, warehouseActorId(user));
  }

  @RequirePermission('inventory.stock.read')
  @Get('/skus/:id/stock-summary')
  @ApiOperation({ summary: 'SKU 재고 요약 (창고별 + 합계)' })
  @ApiParam({ name: 'id', description: 'SKU ID' })
  @ApiResponse({ status: 200, type: SkuStockSummaryDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getSkuStockSummary(@Param('id') id: string): Promise<SkuStockSummaryDto> {
    return this.stockProjection.getSkuSummary(id);
  }

  private canReadEventCost(user: AuthenticatedUser): boolean {
    return this.checkpoints.check('stock_events.cost_read', { roles: user?.roles ?? [] }, ['inventory.cost.read']);
  }
}
