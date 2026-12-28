import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { StockEventListRowDto } from '../stock-projection/dto/stock-event-list.dto';
import { UUID_PATTERN } from '../stock-projection/dto/stock-summary-by-group.dto';
import { STOCK_EVENT_NOTE_STATUSES, type StockEventNoteStatus } from '../stock-projection/services/stock-event-list';
import { MIN_QUANTITY_MESSAGE } from './stock-event-edit.rules';

const QUANTITY_MAX = 2_147_483_647;

// null 은 안 보낸 것이 아니라 잘못 보낸 값이다
const WhenSent = () => ValidateIf((_, value) => value !== undefined);

export class EditStockEventDto {
  @ApiProperty({ maxLength: 90, description: '같은 요청을 다시 보내도 한 번만 반영한다' })
  @IsString()
  @Matches(/\S/)
  @MaxLength(90)
  idempotencyKey: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '화면을 열 때 받은 lastEditId. 그 뒤에 누가 고쳤으면 409',
  })
  @ValidateIf((_, value) => value !== null)
  @Matches(UUID_PATTERN)
  lastEditId: string | null;

  @ApiProperty({ required: false, minimum: 1, description: '고친 뒤의 수량. 뺀 기록도 부호 없이 적는다' })
  @WhenSent()
  @IsInt()
  @Min(1, { message: MIN_QUANTITY_MESSAGE })
  @Max(QUANTITY_MAX, { message: '수량이 너무 커요' })
  quantity?: number;

  @ApiProperty({ required: false })
  @WhenSent()
  @Matches(UUID_PATTERN)
  warehouseId?: string;

  @ApiProperty({ required: false, description: '공급처는 비울 수 없다' })
  @WhenSent()
  @Matches(UUID_PATTERN)
  supplierId?: string;

  @ApiProperty({ required: false, minimum: 0, description: '원가는 비울 수 없다' })
  @WhenSent()
  @IsInt({ message: '원가를 숫자로 적어 주세요' })
  @Min(0, { message: '원가는 0원부터 적을 수 있어요' })
  @Max(Number.MAX_SAFE_INTEGER, { message: '원가가 너무 커요' })
  unitCost?: number;

  @ApiProperty({ required: false, maxLength: 255, description: '빈 글자를 보내면 지운다' })
  @WhenSent()
  @IsString()
  @MaxLength(255, { message: '작업메모는 255자까지 적을 수 있어요' })
  memo?: string;

  @ApiProperty({
    required: false,
    enum: STOCK_EVENT_NOTE_STATUSES,
    description: 'done 이면 지금 작업메모를 완료한 메모로 옮기고 비운다',
  })
  @WhenSent()
  @IsIn(STOCK_EVENT_NOTE_STATUSES)
  noteStatus?: StockEventNoteStatus;

  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    description: '화면에서 본 작업메모. 메모나 처리여부를 바꿀 때 보내면 그 사이 바뀌었을 때 409',
  })
  @IsOptional()
  @IsString()
  seenMemo?: string | null;

  @ApiProperty({
    required: false,
    enum: STOCK_EVENT_NOTE_STATUSES,
    description: '화면에서 본 처리여부. seenMemo 와 같이 쓴다',
  })
  @WhenSent()
  @IsIn(STOCK_EVENT_NOTE_STATUSES)
  seenNoteStatus?: StockEventNoteStatus;
}

export class StockEventHolderDto {
  @ApiProperty({ type: String, nullable: true, description: '주문번호' })
  orderNo: string | null;

  @ApiProperty()
  quantity: number;
}

export class StockEventNoteDto {
  @ApiProperty()
  memo: string;

  @ApiProperty({ type: String, nullable: true })
  actorId: string | null;

  @ApiProperty({ description: 'ISO 시각' })
  createdAt: string;
}

export class StockEventDetailDto extends StockEventListRowDto {
  @ApiProperty({ type: String, nullable: true, description: '마지막 수정 내역. 고칠 때 그대로 돌려보낸다' })
  lastEditId: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'ISO 시각' })
  lastEditedAt: string | null;

  @ApiProperty({ description: '줄일 수 있는 가장 작은 수량, 부호 없음' })
  minQuantity: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '늘릴 수 있는 가장 큰 수량, 부호 없음. 제한이 없으면 null',
  })
  maxQuantity: number | null;

  @ApiProperty({ type: String, nullable: true, description: '수량을 못 고치는 까닭' })
  quantityLock: string | null;

  @ApiProperty({ type: String, nullable: true, description: '창고를 못 고치는 까닭' })
  warehouseLock: string | null;

  @ApiProperty({ type: String, nullable: true, description: '삭제할 수 없는 까닭' })
  deleteLock: string | null;

  @ApiProperty({ type: Number, nullable: true, description: '지금 취소할 수 있는 수량. 입고가 아니면 null' })
  cancelableQty: number | null;

  @ApiProperty({ type: Number, nullable: true, description: '지금 회송할 수 있는 수량. 입고가 아니면 null' })
  returnableQty: number | null;

  @ApiProperty({ type: [StockEventHolderDto], description: '이 재고를 잡고 있는 작업 중인 주문' })
  heldBy: StockEventHolderDto[];

  @ApiProperty({ description: '선반에 넣은 수량' })
  putawayQty: number;

  @ApiProperty({ description: '회송한 수량' })
  returnedQty: number;

  @ApiProperty({ type: [StockEventNoteDto], description: '완료한 작업메모, 최근 것부터' })
  notes: StockEventNoteDto[];
}
