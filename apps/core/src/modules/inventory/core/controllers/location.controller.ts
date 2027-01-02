import { Controller, Get, Post, Put, Body, Param, Query, HttpStatus, Logger } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBody,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { LocationService } from '../services/location.service';
import {
  CreateColumnDto,
  CreateRackDto,
  CreateShelfDto,
  CreateZoneLocationDto,
  AddCustomBinDto,
  LocationCreateResultDto,
  ShelfDto,
} from '../dto/location-create.dto';
import { UpdateLocationDto, UpdateColumnDto, UpdateRackDto } from '../dto/location-update.dto';
import { LocationQueryDto, ColumnQueryDto, RackQueryDto } from '../dto/location-query.dto';
import {
  BaseLocationResponseDto,
  LocationColumnResponseDto,
  LocationRackResponseDto,
  StandardLocationResponseDto,
  ZoneLocationResponseDto,
  LocationListResponseDto,
} from '../dto/location-response.dto';
import { LocationMapper } from '../mappers/location.mapper';

@ApiTags('Location Management')
@ApiExtraModels(StandardLocationResponseDto, ZoneLocationResponseDto)
@Controller('locations')
export class LocationController {
  private readonly logger = new Logger(LocationController.name);

  constructor(private readonly locationService: LocationService) {}

  @RequirePermission('inventory.master.write')
  @Post('/warehouses/:warehouseId/columns')
  @ApiOperation({ summary: '새 열(Column) 생성' })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiBody({ type: CreateColumnDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: '열이 성공적으로 생성되었습니다.',
    type: LocationColumnResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: '잘못된 요청 (중복된 열 이름 등)',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createColumn(@Param('warehouseId') warehouseId: string, @Body() dto: CreateColumnDto) {
    this.logger.log(`Creating column ${dto.columnName} for warehouse ${warehouseId}`);
    return await this.locationService.createColumn(warehouseId, dto);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/warehouses/:warehouseId/columns')
  @ApiOperation({ summary: '창고의 모든 열 조회' })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiQuery({ name: 'isActive', required: false, type: 'boolean', description: '활성 상태 필터' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '열 목록이 성공적으로 조회되었습니다.',
    type: [LocationColumnResponseDto],
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getColumns(@Param('warehouseId') warehouseId: string, @Query() query: ColumnQueryDto) {
    return await this.locationService.getColumns(warehouseId, query.isActive);
  }

  @RequirePermission('inventory.master.write')
  @Put('/columns/:columnId')
  @ApiOperation({ summary: '열 정보 수정' })
  @ApiParam({ name: 'columnId', description: '열 ID' })
  @ApiBody({ type: UpdateColumnDto })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '열 정보가 성공적으로 수정되었습니다.',
    type: LocationColumnResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: '열을 찾을 수 없습니다.',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async updateColumn(@Param('columnId') columnId: string, @Body() dto: UpdateColumnDto) {
    return await this.locationService.updateColumn(columnId, dto);
  }

  @RequirePermission('inventory.master.write')
  @Post('/warehouses/:warehouseId/racks')
  @ApiOperation({
    summary: '새 랙 생성 (빈 자동생성 포함)',
    description: 'autoGenerateBins가 true이면 표준 빈들(A-01-01 형태)을 자동으로 생성합니다.',
  })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiBody({ type: CreateRackDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: '랙과 빈들이 성공적으로 생성되었습니다.',
    type: LocationCreateResultDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: '잘못된 요청 (중복된 랙, 열이 없음 등)',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createRack(@Param('warehouseId') warehouseId: string, @Body() dto: CreateRackDto) {
    this.logger.log(`Creating rack ${dto.columnName}-${dto.rackNumber} for warehouse ${warehouseId}`);
    return await this.locationService.createRack(warehouseId, dto);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/warehouses/:warehouseId/racks')
  @ApiOperation({ summary: '창고의 모든 랙 조회' })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiQuery({ name: 'columnName', required: false, description: '열 이름 필터' })
  @ApiQuery({ name: 'isActive', required: false, type: 'boolean', description: '활성 상태 필터' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '랙 목록이 성공적으로 조회되었습니다.',
    type: [LocationRackResponseDto],
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getRacks(@Param('warehouseId') warehouseId: string, @Query() query: RackQueryDto) {
    const racks = await this.locationService.getRacks(warehouseId, query.columnName, query.isActive);
    return racks.map(LocationMapper.toLocationRackResponseDto);
  }

  @RequirePermission('inventory.master.write')
  @Put('/racks/:rackId')
  @ApiOperation({ summary: '랙 정보 수정' })
  @ApiParam({ name: 'rackId', description: '랙 ID' })
  @ApiBody({ type: UpdateRackDto })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '랙 정보가 수정되었습니다. 자동 생성 랙이면 칸이 끝 번호를 따라 늘고, 사용 중이 아닌 칸만 줄어든다(binChanges).',
    type: LocationRackResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: '랙을 찾을 수 없습니다.',
  })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: '칸 시작 번호가 끝 번호보다 큽니다.' })
  @ApiResponse({ status: HttpStatus.CONFLICT, description: '만들 칸 코드의 로케이션이 다른 곳에 이미 있습니다.' })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async updateRack(@Param('rackId') rackId: string, @Body() dto: UpdateRackDto) {
    return await this.locationService.updateRack(rackId, dto);
  }

  @RequirePermission('inventory.master.write')
  @Post('/warehouses/:warehouseId/shelves')
  @ApiOperation({
    summary: '선반 한 칸 생성',
    description: '랙이 없으면 그 칸만 가진 랙을 함께 만든다. 이미 있는 선반이면 새로 만들지 않고 그 선반을 돌려준다.',
  })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiBody({ type: CreateShelfDto })
  @ApiResponse({ status: HttpStatus.CREATED, description: '만들었거나 이미 있던 선반', type: ShelfDto })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: '선반 번호가 잘못됐거나 열이 없습니다.' })
  @ApiResponse({ status: HttpStatus.CONFLICT, description: '같은 번호의 자리가 중지됐거나 시스템 자리입니다.' })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createShelf(@Param('warehouseId') warehouseId: string, @Body() dto: CreateShelfDto): Promise<ShelfDto> {
    return this.locationService.createShelf(warehouseId, dto);
  }

  @RequirePermission('inventory.master.write')
  @Post('/warehouses/:warehouseId/zones')
  @ApiOperation({
    summary: '새 구역 로케이션 생성',
    description: '한글 이름이 포함된 경우 자동으로 zone-N 형태의 바코드 코드를 생성합니다.',
  })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiBody({ type: CreateZoneLocationDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: '구역 로케이션이 성공적으로 생성되었습니다.',
    type: ZoneLocationResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: '잘못된 요청 (중복된 구역명 등)',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async createZoneLocation(@Param('warehouseId') warehouseId: string, @Body() dto: CreateZoneLocationDto) {
    this.logger.log(`Creating zone location "${dto.code}" for warehouse ${warehouseId}`);
    return await this.locationService.createZoneLocation(warehouseId, dto);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/warehouses/:warehouseId')
  @ApiOperation({
    summary: '창고의 모든 로케이션 조회 (페이징, 필터링, 검색)',
    description: '표준 로케이션과 구역 로케이션을 모두 조회할 수 있습니다.',
  })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '로케이션 목록이 성공적으로 조회되었습니다.',
    type: LocationListResponseDto,
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getLocations(@Param('warehouseId') warehouseId: string, @Query() query: LocationQueryDto) {
    return await this.locationService.getLocations(warehouseId, query);
  }

  @RequirePermission('inventory.stock.read')
  @Get('/:locationId')
  @ApiOperation({ summary: '특정 로케이션 상세 조회' })
  @ApiParam({ name: 'locationId', description: '로케이션 ID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '로케이션 상세 정보가 성공적으로 조회되었습니다.',
    schema: {
      oneOf: [{ $ref: getSchemaPath(StandardLocationResponseDto) }, { $ref: getSchemaPath(ZoneLocationResponseDto) }],
    },
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: '로케이션을 찾을 수 없습니다.',
  })
  @ApiResponse({ status: 403, description: '재고 현장 작업 권한이 없습니다.' })
  async getLocationById(@Param('locationId') locationId: string) {
    return LocationMapper.toLocationResponseDto(await this.locationService.getLocationById(locationId));
  }

  @RequirePermission('inventory.master.write')
  @Put('/:locationId')
  @ApiOperation({ summary: '로케이션 정보 수정 (메타데이터만)' })
  @ApiParam({ name: 'locationId', description: '로케이션 ID' })
  @ApiBody({ type: UpdateLocationDto })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '로케이션 정보가 성공적으로 수정되었습니다.',
    type: BaseLocationResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: '로케이션을 찾을 수 없습니다.',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async updateLocation(@Param('locationId') locationId: string, @Body() dto: UpdateLocationDto) {
    return await this.locationService.updateLocation(locationId, dto);
  }

  @RequirePermission('inventory.master.write')
  @Post('/warehouses/:warehouseId/racks/custom-bins')
  @ApiOperation({
    summary: '기존 랙에 커스텀 빈 추가',
    description: '기존 랙에 "바닥", "상단" 등의 특수 빈을 추가합니다.',
  })
  @ApiParam({ name: 'warehouseId', description: '창고 ID' })
  @ApiBody({ type: AddCustomBinDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: '커스텀 빈이 성공적으로 추가되었습니다.',
    type: StandardLocationResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: '잘못된 요청 (랙이 없음, 중복된 빈 등)',
  })
  @ApiResponse({ status: 403, description: '재고 마스터데이터 관리 권한이 없습니다.' })
  async addCustomBin(@Param('warehouseId') warehouseId: string, @Body() dto: AddCustomBinDto) {
    this.logger.log(`Adding custom bin "${dto.customBinName}" to rack ${dto.columnName}-${dto.rackNumber}`);
    return await this.locationService.addCustomBin(warehouseId, dto);
  }
}
