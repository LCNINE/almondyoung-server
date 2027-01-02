import { ApiProperty } from '@nestjs/swagger';

export class LocationContentItemDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuCode: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ description: 'ON_HAND | DEFECTIVE | IN_TRANSFER | RETURNED' })
  stockState: string;

  @ApiProperty()
  quantity: number;

  @ApiProperty({ description: '이 위치에서 아직 처리하지 않은 입고 수량' })
  inboundPendingQty: number;

  @ApiProperty({ description: '입고 대기와 출고 작업 보관분을 제외한 일반 이동 가능 수량' })
  generallyMovableQty: number;

  @ApiProperty({ type: [String], description: '상품 사진 공개 파일 id, 대표 사진부터' })
  imageFileIds: string[];

  @ApiProperty({ type: String, nullable: true, description: '대표 바코드' })
  barcode: string | null;
}

export class LocationContentsDto {
  @ApiProperty()
  locationId: string;

  @ApiProperty()
  locationCode: string;

  @ApiProperty()
  warehouseId: string;

  @ApiProperty({ type: [LocationContentItemDto] })
  items: LocationContentItemDto[];
}

export class ReturnZoneGoodsItemDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuCode: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ description: '반품 기본존에서 옮길 수 있는 판매 가능 수량' })
  quantity: number;

  @ApiProperty({
    description: '상품의 평소 선반 — 이 창고의 사용 중인 일반 로케이션일 때만',
    nullable: true,
    type: String,
  })
  usualLocationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  usualLocationCode: string | null;

  @ApiProperty({ description: '평소 선반이 비어 있어 적치하며 정할 수 있다(다른 창고에 정해져 있으면 false)' })
  canRememberUsual: boolean;
}

export class ReturnZoneGoodsDto {
  @ApiProperty()
  locationId: string;

  @ApiProperty()
  locationCode: string;

  @ApiProperty()
  warehouseId: string;

  @ApiProperty({ type: [ReturnZoneGoodsItemDto] })
  items: ReturnZoneGoodsItemDto[];
}

export class WarehouseShelfItemDto {
  @ApiProperty()
  locationId: string;

  @ApiProperty()
  locationCode: string;

  @ApiProperty({ type: String, nullable: true })
  locationName: string | null;

  @ApiProperty({ description: '사용 중지된 선반은 재고가 남아 있을 때만 온다' })
  isActive: boolean;

  @ApiProperty({ description: '재고(판매 불가 포함)가 있는 상품 종류 수' })
  skuCount: number;

  @ApiProperty({ description: '재고(판매 불가 포함) 합계' })
  quantity: number;

  @ApiProperty({ type: [String], description: '들어 있는 상품 이름, 이름 순' })
  skuNames: string[];
}

export class WarehouseShelvesDto {
  @ApiProperty()
  warehouseId: string;

  @ApiProperty({ type: [WarehouseShelfItemDto] })
  items: WarehouseShelfItemDto[];
}

export class ShelfOccupantDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ type: String, nullable: true, description: '상품 묶음 이름' })
  productName: string | null;

  @ApiProperty({ description: '이 선반의 정상 재고. 자리만 정해져 있으면 0' })
  quantity: number;

  @ApiProperty({ description: '이 상품의 정해진 선반이다' })
  isUsual: boolean;
}

export class OccupiedShelfDto {
  @ApiProperty()
  locationId: string;

  @ApiProperty()
  locationCode: string;

  @ApiProperty({ type: [ShelfOccupantDto], description: '재고가 있거나 자리가 정해진 상품, 수량 많은 순' })
  products: ShelfOccupantDto[];
}

export class ShelfOccupantsDto {
  @ApiProperty({ type: [OccupiedShelfDto] })
  items: OccupiedShelfDto[];
}

export class LocationHistoryItemDto {
  @ApiProperty()
  eventId: string;

  @ApiProperty()
  occurredAt: Date;

  @ApiProperty({ description: 'RECEIVE·SHIP·MOVE·SCRAP·ADJUST_UP·ADJUST_DOWN 등' })
  transitionType: string;

  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuCode: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ description: '이 선반 기준 들어옴은 +, 나감은 -, 선반 안에서 상태만 바뀌면 0' })
  quantity: number;

  @ApiProperty({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ description: '앞선 변동을 되돌린 변동(취소·회수)' })
  reversal: boolean;
}

export class LocationHistoryDto {
  @ApiProperty()
  locationId: string;

  @ApiProperty({ type: [LocationHistoryItemDto] })
  items: LocationHistoryItemDto[];
}
