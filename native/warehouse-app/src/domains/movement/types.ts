/** GET /inventory/stocks/location/:locationId 의 items[] 한 행. */
export interface LocationContentItem {
  skuId: string;
  skuCode: string;
  skuName: string;
  /** ON_HAND | DEFECTIVE | IN_TRANSFER | RETURNED. 이동 대상은 ON_HAND 뿐이다. */
  stockState: string;
  quantity: number;
  inboundPendingQty: number;
  generallyMovableQty: number;
  imageFileIds?: string[];
  barcode?: string | null;
}

/** GET /inventory/stocks/location/:locationId 응답. */
export interface LocationContents {
  locationId: string;
  locationCode: string;
  warehouseId: string;
  items: LocationContentItem[];
}

/** MovementScreen → useMoveStock 입력. 라인 1개 MoveBatchDto 로 조립된다. */
export interface MoveInput {
  warehouseId: string;
  skuId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  /** 선택 사유. MoveLineDto.memo 로 전달된다. */
  reason?: string;
  /** 평소 선반이 비어 있으면 도착 로케이션으로 정한다(서버가 비어 있을 때만 채운다). */
  rememberAsUsual?: boolean;
  /** (c) 시트 진입 시 1회 생성, 재시도에 재사용. */
  idempotencyKey: string;
}
