import {
  WarehouseActor,
  warehouseActorId,
  warehouseOperationContext,
} from '../../core/services/warehouse-operation-contract';
import { Controller, Post, Body, Get, Query, Param, BadRequestException, Headers } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { User, RequirePermission } from '@app/authorization';
import { InboundService } from '../services/inbound.service';
import { InboundReceiptStateReader } from '../services/inbound-receipt-state.reader';
import { ReceiptLineState } from '../dto/inbound-receipt-state.dto';
import { InboundPutawayReader } from '../services/inbound-putaway.reader';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import {
  SimpleInboundDto,
  IndividualInboundDto,
  PutawayBatchRequestDto,
  PutawayBatchResponseDto,
  PutawayRequestDto,
  ReturnInboundDto,
  CancelInboundDto,
  CancelPutawayDto,
  UndoPutawayDto,
  UndoPutawayResponseDto,
  UpdateInboundLineMemoDto,
  PutawayResponseDto,
} from '../dto/simple-inbound.dto';
import { PutawayPendingListDto, TodayPutawayListDto } from '../dto/putaway-pending.dto';
import {
  InboundReceiptHistoryResponseDto,
  IndividualInboundResponseDto,
  SimpleInboundResponseDto,
} from '../dto/inbound-response.dto';
import { InboundReceiptMapper } from '../mappers/inbound.mapper';
import { InboundReceiptsQueryDto } from '../dto/inbound-receipts-query.dto';

@ApiTags('Inbound')
@Controller('inbound')
export class InboundController {
  @RequirePermission('inventory.stock.operate')
  @Post('simple')
  @ApiOperation({ summary: '간편입고 - SKU 리스트를 지정 위치로 즉시 입고' })
  @ApiResponse({ status: 201, description: '입고가 성공적으로 처리되었습니다.', type: SimpleInboundResponseDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async simpleInbound(
    @Body() dto: SimpleInboundDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    const result = await this.inboundService.simpleInbound(dto, undefined, actorId);
    return InboundReceiptMapper.toSimpleResponseDto(result.receipt, result.lines);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('simple-fullscan')
  @ApiOperation({ summary: '전수조사 간편입고 - (서버는 간편입고와 동일 처리, 기록만 구분)' })
  @ApiResponse({
    status: 201,
    description: '전수조사 간편입고가 성공적으로 처리되었습니다.',
    type: SimpleInboundResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async simpleInboundFullscan(
    @Body() dto: SimpleInboundDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    const result = await this.inboundService.simpleInboundFullscan(dto, undefined, actorId);
    return InboundReceiptMapper.toSimpleResponseDto(result.receipt, result.lines);
  }

  @ApiOperation({ summary: '입고 라인 메모 수정' })
  @ApiResponse({ status: 200, description: '메모가 수정되었습니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  @RequirePermission('inventory.stock.operate')
  @Post('lines/:lineId/memo')
  async updateInboundLineMemo(@Param('lineId') lineId: string, @Body() dto: UpdateInboundLineMemoDto) {
    return this.inboundService.updateInboundLineMemo(lineId, dto);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('individual')
  @ApiOperation({ summary: '개별입고 - 단일 SKU를 지정(옵션) 로케로 입고' })
  @ApiResponse({
    status: 201,
    description: '개별입고가 성공적으로 처리되었습니다.',
    type: IndividualInboundResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async individualInbound(
    @Body() dto: IndividualInboundDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    const result = await this.inboundService.individualInbound(dto, undefined, actorId);
    return InboundReceiptMapper.toIndividualResponseDto(result.receipt, result.line);
  }

  constructor(
    private readonly inboundService: InboundService,
    private readonly putawayReader: InboundPutawayReader,
    private readonly receiptStateReader: InboundReceiptStateReader,
  ) {}

  @RequirePermission('inventory.stock.read')
  @Get('lines/:lineId/state')
  @ApiOperation({ summary: '입고 라인의 현재 처리 상태' })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiResponse({ status: 200, type: ReceiptLineState })
  @ApiResponse({ status: 403, description: '권한 또는 창고 범위가 맞지 않습니다.' })
  async getReceiptLineState(
    @Param('lineId') lineId: string,
    @Query('warehouseId') warehouseId?: string,
  ): Promise<ReceiptLineState> {
    if (typeof lineId !== 'string' || !isUUID(lineId)) throw new BadRequestException('lineId must be a UUID');
    if (typeof warehouseId !== 'string' || !UUID_PATTERN.test(warehouseId))
      throw new BadRequestException('warehouseId must be a UUID');
    // The reader compares the actual receipt warehouse, including canceled/voided lines.
    return this.receiptStateReader.getLineState({ lineId, warehouseId });
  }

  @RequirePermission('inventory.stock.read')
  @Get('history')
  @ApiOperation({ summary: '입고 실적 조회' })
  @ApiQuery({ name: 'skuId', required: false, description: 'SKU ID' })
  @ApiQuery({ name: 'warehouseId', required: false, description: '창고 ID' })
  @ApiQuery({ name: 'days', required: false, description: '조회 기간 (일)', example: 30 })
  @ApiResponse({ status: 200, description: '입고 실적이 성공적으로 조회되었습니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getInboundHistory(
    @Query('skuId') skuId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('days') days?: string,
  ) {
    return this.inboundService.getInboundHistory(skuId, warehouseId, days ? parseInt(days, 10) : 30);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('verify-barcode')
  @ApiOperation({ summary: '입고 검수 - 바코드 스캔' })
  @ApiResponse({ status: 200, description: '바코드가 성공적으로 검증되었습니다.' })
  @ApiResponse({ status: 404, description: '바코드에 해당하는 SKU를 찾을 수 없습니다.' })
  @ApiResponse({ status: 400, description: '스캔한 SKU가 예상 SKU와 다릅니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async verifyInboundByBarcode(@Body() dto: { barcode: string; expectedSkuId?: string }) {
    return this.inboundService.verifyInboundByBarcode(dto.barcode, dto.expectedSkuId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('receipts')
  @ApiOperation({ summary: '회차별 입고내역 조회 - 전체 라인 포함' })
  @ApiResponse({
    status: 200,
    description: '회차별 입고내역이 성공적으로 조회되었습니다.',
    type: InboundReceiptHistoryResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listInboundReceipts(@Query() query: InboundReceiptsQueryDto): Promise<InboundReceiptHistoryResponseDto> {
    if (query.receiptId && !query.warehouseId) {
      throw new BadRequestException('warehouseId is required when filtering by receiptId');
    }
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new BadRequestException('startDate must be on or before endDate');
    }
    return this.inboundService.listInboundReceipts(query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('work-logs')
  @ApiOperation({ summary: '입고 작업 타임라인 조회 (INBOUND/PUTAWAY/RETURN/CANCEL)' })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'skuId', required: false })
  @ApiQuery({ name: 'type', required: false, enum: ['INBOUND', 'PUTAWAY', 'RETURN', 'CANCEL'] })
  @ApiQuery({ name: 'method', required: false, enum: ['individual', 'simple', 'simple_fullscan', 'planned'] })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiQuery({ name: 'receiptId', required: false, description: '입고 회차 UUID' })
  @ApiResponse({ status: 400, description: 'receiptId 가 UUID 가 아님' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listInboundWorkLogs(
    @Query('warehouseId') warehouseId?: string,
    @Query('skuId') skuId?: string,
    @Query('type') type?: 'INBOUND' | 'PUTAWAY' | 'RETURN' | 'CANCEL',
    @Query('method') method?: 'individual' | 'simple' | 'simple_fullscan' | 'planned',
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('receiptId') receiptId?: string,
  ) {
    if (receiptId !== undefined && (typeof receiptId !== 'string' || !isUUID(receiptId))) {
      throw new BadRequestException('receiptId must be a UUID');
    }

    return this.inboundService.listInboundWorkLogs({
      receiptId,
      warehouseId,
      skuId,
      type,
      method,
      startDate,
      endDate,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @RequirePermission('inventory.stock.read')
  @Get('status')
  @ApiOperation({ summary: '집계 입고현황(확정수량) 조회' })
  @ApiQuery({ name: 'skuId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listInboundStatus(
    @Query('skuId') skuId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.inboundService.listInboundStatus({
      skuId,
      warehouseId,
      startDate,
      endDate,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @RequirePermission('inventory.stock.read')
  @Get('putaway/pending')
  @ApiOperation({ summary: '적치 대기 조회 — 시스템 존에 남은 미적치 잔량' })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiQuery({
    name: 'days',
    required: false,
    type: Number,
    example: 1,
    description: '최근 N일 (rolling, now − N×24h). 1~365, 미지정 시 전체 기간',
  })
  @ApiQuery({ name: 'skuIds', required: false, description: '조회할 SKU UUID 목록 (쉼표 구분, 최대 100개)' })
  @ApiQuery({ name: 'originLocationId', required: false, description: '원위치 UUID' })
  @ApiQuery({ name: 'cursor', required: false, description: '동일 조회의 다음 페이지 토큰' })
  @ApiResponse({ status: 400, description: '잘못된 조회 조건 또는 페이지 토큰' })
  @ApiResponse({ status: 200, type: PutawayPendingListDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async listPutawayPending(
    @Query('warehouseId') warehouseId?: string,
    @Query('days') days?: string,
    @Query('skuIds') skuIds?: string,
    @Query('cursor') cursor?: string,
    @Query('originLocationId') originLocationId?: string,
  ): Promise<PutawayPendingListDto> {
    if (typeof warehouseId !== 'string' || !isUUID(warehouseId)) {
      throw new BadRequestException('warehouseId must be a UUID');
    }
    // parseInt 는 '12abc' → 12, '1e21' → 1 처럼 숫자 아닌 접미사를 조용히 잘라먹는다
    // — 순수 숫자 문자열만 허용해 그런 입력을 정직하게 400 으로 거절한다.
    if (days !== undefined && (typeof days !== 'string' || !/^\d+$/.test(days))) {
      throw new BadRequestException('days must be a positive integer between 1 and 365');
    }
    const parsedDays = days === undefined ? undefined : parseInt(days, 10);
    if (parsedDays !== undefined && (parsedDays < 1 || parsedDays > 365)) {
      throw new BadRequestException('days must be a positive integer between 1 and 365');
    }
    let parsedSkuIds: string[] | undefined;
    if (skuIds !== undefined) {
      if (typeof skuIds !== 'string') throw new BadRequestException('skuIds must be comma-separated UUIDs');
      const ids = skuIds.split(',');
      if (ids.length > 100 || ids.some((id) => !isUUID(id))) {
        throw new BadRequestException('skuIds must contain between 1 and 100 UUIDs');
      }
      parsedSkuIds = [...new Set(ids.map((id) => id.toLowerCase()))];
    }
    if (originLocationId !== undefined && (typeof originLocationId !== 'string' || !isUUID(originLocationId))) {
      throw new BadRequestException('originLocationId must be a UUID');
    }
    return this.putawayReader.listPending({
      warehouseId,
      days: parsedDays,
      skuIds: parsedSkuIds,
      cursor,
      originLocationId,
    });
  }

  @RequirePermission('inventory.stock.operate')
  @Post('putaway')
  @ApiOperation({ summary: '입고 적치(즉시 이동): 원위치에서 목적지로 즉시 이동' })
  @ApiResponse({ status: 201, description: '적치가 성공적으로 처리되었습니다.', type: PutawayResponseDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async putaway(
    @Body() dto: PutawayRequestDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    return this.inboundService.putawayFromOrigin(dto, undefined, actorId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('putaway/batch')
  @ApiOperation({ summary: '묶음 적치: 같은 상품의 여러 입고 라인을 한 선반으로 — 전부 넣거나 전부 안 넣는다' })
  @ApiResponse({ status: 201, type: PutawayBatchResponseDto })
  @ApiResponse({ status: 400, description: '겹친 라인 · 다른 상품이나 창고가 섞임 · 남은 수량 초과' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async putawayBatch(
    @Body() dto: PutawayBatchRequestDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<PutawayBatchResponseDto> {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    return this.inboundService.putawayBatchFromOrigin(dto, undefined, actorId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('putaway/cancel')
  @ApiOperation({ summary: '적치 취소: 오늘 한 적치를 통째로 되돌려 적치 대기로 돌린다' })
  @ApiResponse({ status: 201, description: '적치를 취소했습니다.' })
  @ApiResponse({ status: 400, description: '오늘 적치가 아님' })
  @ApiResponse({ status: 409, description: '이미 취소함 · 선반 잔량 부족' })
  async cancelPutaway(
    @Body() dto: CancelPutawayDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey) ?? warehouseActorId(user);
    return this.inboundService.cancelPutaway(dto, undefined, actorId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('putaway/undo')
  @ApiOperation({ summary: '묶음 적치 되돌리기: 적치와 함께 옮긴 상품·바꾼 정해진 선반까지 한 번에 되돌린다' })
  @ApiResponse({ status: 201, type: UndoPutawayResponseDto })
  @ApiResponse({ status: 400, description: '오늘 적치가 아님' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  @ApiResponse({ status: 404, description: '되돌릴 적치를 찾을 수 없음' })
  @ApiResponse({ status: 409, description: '이미 취소함 · 선반 잔량 부족' })
  async undoPutaway(
    @Body() dto: UndoPutawayDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<UndoPutawayResponseDto> {
    const actorId = warehouseOperationContext(dto, user, headerKey) ?? warehouseActorId(user);
    return this.inboundService.undoPutaway(dto, undefined, actorId);
  }

  @RequirePermission('inventory.stock.read')
  @Get('putaway/today')
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiOperation({ summary: '오늘(KST) 이 창고에서 한 적치 — 최신 먼저, 취소 여부 포함' })
  @ApiResponse({ status: 200, type: TodayPutawayListDto })
  async listTodayPutaways(@Query('warehouseId') warehouseId?: string): Promise<TodayPutawayListDto> {
    if (!warehouseId || !isUUID(warehouseId)) throw new BadRequestException('warehouseId is required');

    return this.putawayReader.listToday({ warehouseId });
  }

  @RequirePermission('inventory.stock.operate')
  @Post('return')
  @ApiOperation({ summary: '입고 회송: 원위치 잔량에서 차감' })
  @ApiResponse({ status: 201, description: '회송이 성공적으로 처리되었습니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async returnInbound(
    @Body() dto: ReturnInboundDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    return this.inboundService.returnInbound(dto, undefined, actorId);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('cancel')
  @ApiOperation({ summary: '입고 취소: 오입고 정정, 원위치 잔량에서 차감' })
  @ApiResponse({ status: 201, description: '입고취소가 성공적으로 처리되었습니다.' })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async cancelInbound(
    @Body() dto: CancelInboundDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ) {
    const actorId = warehouseOperationContext(dto, user, headerKey) ?? warehouseActorId(user);
    return this.inboundService.cancelInbound(dto, undefined, actorId);
  }
}
