import {
  authenticatedWarehouseActor,
  WarehouseActor,
  warehouseOperationContext,
} from '../../core/services/warehouse-operation-contract';
import { Controller, Post, Body, Get, Param, Query, Headers } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { User, RequirePermission } from '@app/authorization';
import { MovementService } from '../services/movement.service';
import { MoveBatchDto } from '../dto/move-batch.dto';
import { ShelfHistoryQueryDto, ShelfHistoryResponseDto } from '../dto/shelf-history.dto';
import { ChangeUsualShelfDto, ChangeUsualShelfResponseDto } from '../dto/usual-shelf.dto';
import {
  MovementJobWithLinesDto,
  MovementHistoryResponseDto,
  MoveImmediatelyResponseDto,
} from '../dto/movement-response.dto';
import { MovementJobMapper, MovementWorkLogMapper } from '../mappers/movement.mapper';

@ApiTags('Movement')
@Controller('movement')
export class MovementController {
  constructor(private readonly movementService: MovementService) {}

  @RequirePermission('inventory.stock.operate')
  @Post('move')
  @ApiOperation({ summary: '동일 창고 내 즉시 이동(배치)' })
  @ApiResponse({
    status: 200,
    description: '이동 작업이 성공적으로 처리되었습니다.',
    type: MoveImmediatelyResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async moveImmediately(
    @Body() dto: MoveBatchDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<MoveImmediatelyResponseDto> {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    const result = await this.movementService.moveImmediately(dto, actorId);
    // 이 필드가 생기기 전에 저장된 멱등 응답을 되돌려줄 때는 없다.
    return {
      ...MovementJobMapper.toWithLinesDto(result.job, result.lines),
      usualShelfSkuIds: result.usualShelfSkuIds ?? [],
    };
  }

  @RequirePermission('inventory.stock.operate')
  @Post('usual-shelf')
  @ApiOperation({ summary: '정해진 선반 변경 — 고른 재고를 새 선반으로 함께 옮긴다' })
  @ApiResponse({ status: 201, type: ChangeUsualShelfResponseDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  @ApiResponse({ status: 409, description: '이미 정해진 선반이거나 다른 창고에 정해진 선반이 있습니다.' })
  async changeUsualShelf(
    @Body() dto: ChangeUsualShelfDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<ChangeUsualShelfResponseDto> {
    warehouseOperationContext(dto, user, headerKey);

    return this.movementService.changeUsualShelf(dto, authenticatedWarehouseActor(user));
  }

  @RequirePermission('inventory.stock.read')
  @Get('shelf-history')
  @ApiOperation({ summary: '선반 내역 — 정해진 선반 변경과 물건 옮김을 최근 것부터' })
  @ApiResponse({ status: 200, type: ShelfHistoryResponseDto })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async shelfHistory(@Query() query: ShelfHistoryQueryDto): Promise<ShelfHistoryResponseDto> {
    return this.movementService.getShelfHistory(query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('jobs/:jobId')
  @ApiOperation({ summary: '이동 작업 상세 조회' })
  @ApiResponse({
    status: 200,
    description: '작업 상세를 반환합니다.',
    type: MovementJobWithLinesDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getJob(@Param('jobId') jobId: string): Promise<MovementJobWithLinesDto> {
    const { job, lines } = await this.movementService.getJobById(jobId);
    return MovementJobMapper.toWithLinesDto(job, lines);
  }

  @RequirePermission('inventory.stock.read')
  @Get('history')
  @ApiOperation({ summary: '이동 작업 히스토리 조회' })
  @ApiQuery({ name: 'skuId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'days', required: false, example: 7 })
  @ApiResponse({
    status: 200,
    description: '히스토리를 반환합니다.',
    type: MovementHistoryResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async history(
    @Query('skuId') skuId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('days') days?: string,
  ): Promise<MovementHistoryResponseDto> {
    const parsedDays = days ? parseInt(days, 10) : 7;
    const logs = await this.movementService.getMovementHistory({
      skuId,
      warehouseId,
      days: parsedDays,
    });

    return {
      logs: logs.map((log) => MovementWorkLogMapper.toDto(log)),
      days: parsedDays,
      total: logs.length,
    };
  }
}
