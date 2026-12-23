import { LABEL_MAX_COPIES } from '@packages/domain-types';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LABEL_COPIES_MESSAGE } from '../labels/inventory-labels.batch';
import { WarehouseOperationVersionDto } from '../core/services/warehouse-operation-contract';
import { UUID_PATTERN } from '../stock-projection/dto/stock-summary-by-group.dto';

export const LABEL_QUEUE_SORTS = ['created', 'name', 'supplier'] as const;
export type LabelQueueSort = (typeof LABEL_QUEUE_SORTS)[number];

export const LABEL_QUEUE_MAX_ITEMS = 500;
export const LABEL_QUEUE_DELETE_MESSAGE = 'ids 와 all 중 하나만 보내야 합니다.';

const WithoutIds = ValidateBy({
  name: 'labelQueueWithoutIds',
  validator: {
    validate: (_value, args) => args !== undefined && Reflect.get(args.object, 'ids') === undefined,
    defaultMessage: () => LABEL_QUEUE_DELETE_MESSAGE,
  },
});

export class LabelQueueListQueryDto {
  @ApiPropertyOptional({ enum: LABEL_QUEUE_SORTS, default: 'created' })
  @IsOptional()
  @IsIn(LABEL_QUEUE_SORTS)
  sort?: LabelQueueSort;

  @ApiPropertyOptional({ description: '주면 줄마다 이 창고의 정해진 선반과 들어간 곳을 함께 싣는다' })
  @IsOptional()
  @Matches(UUID_PATTERN)
  warehouseId?: string;
}

export class LabelQueueAddItemDto {
  @ApiProperty()
  @IsUUID()
  skuId!: string;

  @ApiProperty({ minimum: 1, maximum: LABEL_MAX_COPIES })
  @IsInt({ message: LABEL_COPIES_MESSAGE })
  @Min(1, { message: LABEL_COPIES_MESSAGE })
  @Max(LABEL_MAX_COPIES, { message: LABEL_COPIES_MESSAGE })
  copies!: number;

  @ApiProperty({ description: '입고된 상품이면 true, 미입고면 false' })
  @IsBoolean()
  received!: boolean;
}

export class LabelQueueAddDto {
  @ApiProperty({ type: [LabelQueueAddItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => LabelQueueAddItemDto)
  items!: LabelQueueAddItemDto[];
}

export class LabelQueueSetCopiesDto {
  @ApiProperty({ minimum: 1, maximum: LABEL_MAX_COPIES })
  @IsInt({ message: LABEL_COPIES_MESSAGE })
  @Min(1, { message: LABEL_COPIES_MESSAGE })
  @Max(LABEL_MAX_COPIES, { message: LABEL_COPIES_MESSAGE })
  copies!: number;
}

export class LabelQueueDeleteDto {
  @ApiPropertyOptional({ type: [String], description: '지울 줄 id. all 과 둘 중 하나만' })
  @ValidateIf((o: LabelQueueDeleteDto) => o.all === undefined || o.ids !== undefined)
  @IsArray({ message: LABEL_QUEUE_DELETE_MESSAGE })
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsUUID('all', { each: true })
  ids?: string[];

  @ApiPropertyOptional({ description: 'true 면 전부 지운다. ids 와 둘 중 하나만' })
  @ValidateIf((o: LabelQueueDeleteDto) => o.all !== undefined)
  @Equals(true)
  @WithoutIds
  all?: boolean;
}

export class LabelQueueConsumeItemDto {
  @ApiProperty()
  @IsUUID()
  id!: string;

  @ApiProperty({ minimum: 1, maximum: LABEL_MAX_COPIES, description: '인쇄한 장수' })
  @IsInt({ message: LABEL_COPIES_MESSAGE })
  @Min(1, { message: LABEL_COPIES_MESSAGE })
  @Max(LABEL_MAX_COPIES, { message: LABEL_COPIES_MESSAGE })
  copies!: number;
}

export class LabelQueueConsumeDto {
  @ApiProperty({ type: [LabelQueueConsumeItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => LabelQueueConsumeItemDto)
  items!: LabelQueueConsumeItemDto[];
}

export class LabelQueueExpectedLineDto {
  @ApiProperty()
  @IsUUID()
  id!: string;

  @ApiProperty({ minimum: 1, maximum: LABEL_MAX_COPIES })
  @IsInt({ message: LABEL_COPIES_MESSAGE })
  @Min(1, { message: LABEL_COPIES_MESSAGE })
  @Max(LABEL_MAX_COPIES, { message: LABEL_COPIES_MESSAGE })
  copies!: number;
}

export class LabelQueueReceiveShelfDto {
  @ApiProperty({ description: '선반을 고른 줄 id. ids 에 있어야 한다' })
  @IsUUID('all')
  id!: string;

  @ApiProperty({ description: '넣을 선반 로케이션 ID — 입고 창고의 사용 중인 일반 로케이션' })
  @IsUUID()
  locationId!: string;

  @ApiPropertyOptional({ description: '상품의 정해진 선반이 없으면 이 선반으로 정한다' })
  @IsOptional()
  @IsBoolean()
  rememberAsUsual?: boolean;
}

export class LabelQueueReceiveDto extends WarehouseOperationVersionDto {
  @ApiProperty({ type: [String], description: '입고할 줄 id. 미입고 줄만 입고한다' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsUUID('all', { each: true })
  ids!: string[];

  @ApiProperty()
  @IsUUID()
  warehouseId!: string;

  @ApiProperty({ maxLength: 90, description: '요청 멱등 키 — 같은 작업의 재시도는 같은 값을 쓴다' })
  @IsString()
  @Matches(/\S/)
  @MaxLength(90)
  idempotencyKey!: string;

  @ApiPropertyOptional({
    type: [LabelQueueExpectedLineDto],
    description:
      '화면에서 본 미입고 줄 매수. 보내면 하나라도 다르거나 없을 때 아무것도 입고하지 않고 409 LABEL_QUEUE_CHANGED',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => LabelQueueExpectedLineDto)
  expected?: LabelQueueExpectedLineDto[];

  @ApiPropertyOptional({
    type: [LabelQueueReceiveShelfDto],
    description: '줄마다 넣을 선반. 보내지 않은 줄은 입고기본존으로 들어가 적치 대기로 남는다',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LABEL_QUEUE_MAX_ITEMS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => LabelQueueReceiveShelfDto)
  shelves?: LabelQueueReceiveShelfDto[];
}

export class LabelQueueLandedDto {
  @ApiProperty({ type: String, nullable: true, description: '들어간 선반 코드. 적치 대기면 null' })
  code!: string | null;

  @ApiProperty({ description: '입고존에 남아 적치를 기다린다' })
  pending!: boolean;
}

export class LabelQueueLineDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  skuId!: string;

  @ApiProperty()
  skuCode!: string;

  @ApiProperty({ type: String, nullable: true })
  barcode!: string | null;

  @ApiProperty()
  productName!: string;

  @ApiProperty()
  optionName!: string;

  @ApiProperty({ type: String, nullable: true })
  supplierName!: string | null;

  @ApiProperty()
  received!: boolean;

  @ApiProperty()
  copies!: number;

  @ApiProperty({ description: '지운 SKU 의 줄이면 true' })
  deleted!: boolean;

  @ApiProperty()
  createdAt!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '정해진 선반 로케이션 ID — 등록된 쓰는 선반일 때만. warehouseId 를 줬을 때만 싣는다',
  })
  usualShelfId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '정해진 선반 코드, usualShelfId 가 null 이면 가져온 글자. warehouseId 를 줬을 때만 싣는다',
  })
  usualShelfCode?: string | null;

  @ApiPropertyOptional({ description: '고른 선반을 서버가 기억할 수 있다. warehouseId 를 줬을 때만 싣는다' })
  canRememberUsual?: boolean;

  @ApiPropertyOptional({
    type: LabelQueueLandedDto,
    nullable: true,
    description:
      '입고됨 줄의 상품이 이 창고에 가장 최근에 들어간 곳. 적치가 끝났거나 입고 기록이 없거나 미입고 줄이면 null. warehouseId 를 줬을 때만 싣는다',
  })
  landed?: LabelQueueLandedDto | null;
}

export class LabelQueueListDto {
  @ApiProperty({ type: [LabelQueueLineDto] })
  lines!: LabelQueueLineDto[];
}

export class LabelQueueAddResultDto {
  @ApiProperty({ description: '새로 생기거나 매수가 더해진 줄 수' })
  added!: number;
}

export class LabelQueueDeleteResultDto {
  @ApiProperty()
  deleted!: number;
}

export class LabelQueueConsumeResultDto {
  @ApiProperty({ description: '매수를 뺀 줄 수' })
  consumed!: number;

  @ApiProperty({ description: '매수가 0 이 되어 지운 줄 수' })
  removed!: number;
}

export class LabelQueueReceiveResultDto {
  @ApiProperty({ description: '입고한 줄 수' })
  received!: number;

  @ApiProperty({ type: [String], description: '입고한 SKU 들의 입고됨 줄 id' })
  lineIds!: string[];
}
