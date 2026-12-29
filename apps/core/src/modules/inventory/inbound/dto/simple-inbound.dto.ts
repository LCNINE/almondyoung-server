import { WarehouseOperationVersionDto } from '../../core/services/warehouse-operation-contract';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsUUID,
  IsNotEmpty,
  IsArray,
  ValidateNested,
  IsNumber,
  Min,
  IsOptional,
  IsString,
  MaxLength,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  ArrayMinSize,
  ArrayMaxSize,
  Matches,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import { RepeatCheckDto } from '../../core/dto/inventory/repeat-check.dto';
import type { PutawayShelfInput } from '../kernel/inbound-receipt.kernel';

const PUTAWAY_SHELF_INPUTS = ['scan', 'typed', 'picked'] as const;
const PUTAWAY_BATCH_MAX_LINES = 200;
const PUTAWAY_MAX_DISPLACED = 100;
const PUTAWAY_UNDO_MAX_KEYS = 100;

export class SimpleInboundItemDto {
  @ApiProperty({ description: 'SKU ID' })
  @IsUUID()
  @IsNotEmpty()
  skuId: string;

  @ApiProperty({ description: '입고 수량', minimum: 1 })
  @IsNumber()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: '입고 메모', required: false })
  @IsOptional()
  memo?: string;

  @ApiProperty({
    description: '넣을 선반 로케이션 ID — 같은 창고의 사용 중인 일반 로케이션. 비우면 입고기본존',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiProperty({
    description:
      '상품의 평소 선반이 비어 있으면 이 줄의 선반으로 정한다. 이미 정해져 있거나 locationId 가 없으면 바꾸지 않는다.',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  rememberAsUsual?: boolean;
}

export class SimpleInboundDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '타겟 창고 ID' })
  @IsUUID()
  @IsNotEmpty()
  warehouseId: string;

  @ApiProperty({ type: [SimpleInboundItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SimpleInboundItemDto)
  items: SimpleInboundItemDto[];

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;

  @ApiPropertyOptional({
    description:
      '보내면 최근 60분 안에 같은 창고·상품·수량의 다른 입고가 있을 때 반영하지 않고 409 RECENT_SAME_STOCK_CHANGE',
    type: RepeatCheckDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RepeatCheckDto)
  repeatCheck?: RepeatCheckDto;
}

export class IndividualInboundDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '타겟 창고 ID' })
  @IsUUID()
  @IsNotEmpty()
  warehouseId: string;

  @ApiProperty({ description: 'SKU ID' })
  @IsUUID()
  @IsNotEmpty()
  skuId: string;

  @ApiProperty({ description: '입고 수량', minimum: 1 })
  @IsNumber()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: '타겟 로케이션 ID', required: false })
  @IsUUID()
  @IsOptional()
  locationId?: string;

  @ApiProperty({ description: '입고 메모', required: false })
  @IsOptional()
  memo?: string;

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;
}

export class PutawayResponseDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ description: '이번 적치로 평소 선반을 정했다' })
  usualShelfSet: boolean;

  @ApiProperty({
    description: '적치 기록 ID. 적치 취소에 쓴다. 이 칸이 생기기 전에 저장된 같은 요청의 응답에는 없다',
    required: false,
  })
  workLogId?: string;
}

export class PutawayRequestDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '입고 라인 ID' })
  @IsUUID()
  @IsNotEmpty()
  lineId: string;

  @ApiProperty({ description: '목적지 로케이션 ID' })
  @IsUUID()
  @IsNotEmpty()
  toLocationId: string;

  @ApiProperty({ description: '이동 수량', minimum: 1 })
  @IsNumber()
  @Min(1)
  quantity: number;

  @ApiProperty({
    description: '상품의 평소 선반이 비어 있으면 이 목적지로 정한다. 이미 정해져 있으면 바꾸지 않는다.',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  rememberAsUsual?: boolean;

  @ApiProperty({
    description: '선반을 어떻게 골랐는지 — 찍음·입력·목록에서 고름',
    enum: PUTAWAY_SHELF_INPUTS,
    required: false,
  })
  @IsOptional()
  @IsIn([...PUTAWAY_SHELF_INPUTS])
  shelfInput?: PutawayShelfInput;

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;
}

export class PutawayBatchLineDto {
  @ApiProperty({ description: '입고 라인 ID' })
  @IsUUID()
  lineId: string;

  @ApiProperty({ description: '이동 수량', minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;
}

export class PutawayDisplacedDto {
  @ApiProperty({ description: '비켜 줄 상품 SKU ID' })
  @Matches(UUID_PATTERN)
  skuId: string;

  @ApiProperty({ description: '옮겨 갈 선반 ID' })
  @Matches(UUID_PATTERN)
  toLocationId: string;

  @ApiProperty({ description: '화면에서 본 수량. 지금과 다르면 409. 자리만 정해진 상품은 0', minimum: 0 })
  @IsInt()
  @Min(0)
  quantity: number;
}

export class PutawayBatchRequestDto extends WarehouseOperationVersionDto {
  @ApiProperty({
    type: [PutawayBatchLineDto],
    description: '함께 넣을 입고 라인 — 모두 같은 상품·같은 창고여야 하고 같은 라인을 두 번 보낼 수 없다',
    minItems: 1,
    maxItems: PUTAWAY_BATCH_MAX_LINES,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PUTAWAY_BATCH_MAX_LINES)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => PutawayBatchLineDto)
  lines: PutawayBatchLineDto[];

  @ApiProperty({ description: '목적지 로케이션 ID' })
  @IsUUID()
  toLocationId: string;

  @ApiProperty({
    description: '상품의 정해진 선반이 없으면 이 목적지로 정한다. 이미 정해져 있으면 바꾸지 않는다.',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  rememberAsUsual?: boolean;

  @ApiProperty({
    description: '선반을 어떻게 골랐는지 — 찍음·입력·목록에서 고름',
    enum: PUTAWAY_SHELF_INPUTS,
    required: false,
  })
  @IsOptional()
  @IsIn([...PUTAWAY_SHELF_INPUTS])
  shelfInput?: PutawayShelfInput;

  @ApiPropertyOptional({
    type: [PutawayDisplacedDto],
    description: '목적지에 있던 다른 상품들 — 새 선반으로 옮긴 뒤 넣는다. 하나라도 못 옮기면 적치도 하지 않는다.',
    maxItems: PUTAWAY_MAX_DISPLACED,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PUTAWAY_MAX_DISPLACED)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => PutawayDisplacedDto)
  displaced?: PutawayDisplacedDto[];

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;
}

export class PutawayDisplacedResultDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  toLocationId: string;

  @ApiProperty({ type: String, nullable: true, description: '옮긴 재고 이벤트. 옮길 수량이 없었으면 null' })
  eventId: string | null;

  @ApiProperty({ description: '정해진 선반도 옮겨 간 선반으로 바꿨다' })
  usualShelfChanged: boolean;

  @ApiProperty({ type: String, nullable: true, description: '바꾸기 전 상품에 적혀 있던 정해진 선반' })
  previousShelfId: string | null;
}

export class PutawayBatchResponseDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ description: '이번 적치로 정해진 선반을 정했다' })
  usualShelfSet: boolean;

  @ApiProperty({ type: [String], description: '적치 기록 ID — 요청한 lines 순서. 적치 취소에 쓴다' })
  workLogIds: string[];

  @ApiPropertyOptional({ type: [PutawayDisplacedResultDto], description: '함께 옮긴 상품들' })
  displaced?: PutawayDisplacedResultDto[];
}

export class UndoPutawayDto extends WarehouseOperationVersionDto {
  @ApiProperty({ type: [String], description: '되돌릴 묶음 적치들의 멱등 키 — 한 번에 넣느라 나눠 보낸 것 전부' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PUTAWAY_UNDO_MAX_KEYS)
  @IsString({ each: true })
  @MaxLength(90, { each: true })
  putawayKeys: string[];

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;
}

export class UndoPutawayResponseDto {
  @ApiProperty({ example: true })
  success: boolean;
}

export class CancelPutawayDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '취소할 적치 기록 ID' })
  @IsUUID()
  workLogId: string;

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;
}

export class ReturnInboundDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '입고 라인 ID' })
  @IsUUID()
  @IsNotEmpty()
  lineId: string;

  @ApiProperty({ description: '회송 수량', minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: '회송 사유', required: false, maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: '화면에서 본 창고. 보내면 그 뒤에 다른 창고로 옮겨졌을 때 409',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Matches(UUID_PATTERN)
  expectedWarehouseId?: string;
}

export class CancelInboundDto extends WarehouseOperationVersionDto {
  @ApiProperty({ description: '입고 라인 ID' })
  @IsUUID()
  @IsNotEmpty()
  lineId: string;

  @ApiProperty({ description: '취소 수량', minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: '요청 멱등 키 — 클라이언트 생성 UUID, 같은 작업의 재시도는 같은 값 재사용' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '화면에서 본 기록의 마지막 수정 내역. 보내면 그 뒤에 누가 고쳤을 때 409',
  })
  @IsOptional()
  @IsUUID()
  lastEditId?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: '화면에서 본 창고. 보내면 그 뒤에 다른 창고로 옮겨졌을 때 409',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Matches(UUID_PATTERN)
  expectedWarehouseId?: string;
}

export class UpdateInboundLineMemoDto {
  @ApiProperty({ description: '메모 내용', maxLength: 255 })
  @IsString()
  @MaxLength(255)
  memo: string;
}
