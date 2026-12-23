/** SkuResponseDto.barcodes[] 한 행. packingUnit 은 바코드마다 다르다. */
export interface SkuBarcodeItem {
  id: string;
  barcode: string;
  isPrimary: boolean;
  /** 이 바코드 1회 스캔이 뜻하는 낱개 수량. 미설정이면 null. */
  packingUnit?: number | null;
}

/** 재고조회 목록 표시용 최소 필드. 백엔드 SkuResponseDto의 부분집합. */
export interface SkuSearchItem {
  id: string;
  code: string;
  name: string;
  optionKey?: string | null;
  /** search/advanced 응답에서 계산되는 현재고(전 창고 합산 또는 warehouseId 한정). */
  currentStock: number;
  /** 안전재고. 0이면 부족 판정 제외. */
  safetyStock: number;
  /**
   * GET /inventory/skus?barcode= 응답에만 담긴다(search/advanced 에는 없다).
   * 입고 화면이 "스캔한 바코드의 포장단위"를 고르는 데 쓴다.
   */
  barcodes?: SkuBarcodeItem[];
  /** 보여 줄 사진의 공개 파일 id. 대표 사진이 먼저 온다. 옛 core 는 내려주지 않는다. */
  imageFileIds?: string[];
}

/** GET /inventory/skus/:id — SkuResponseDto 중 현장에서 쓰는 필드만. */
export interface SkuDetail {
  id: string;
  code: string;
  name: string;
  optionKey?: string | null;
  safetyStock: number;
  barcodes: Array<{ id: string; barcode: string; isPrimary: boolean }>;
  /** 전 창고 합산 현재고. */
  currentStock?: number | null;
  /** 보여 줄 사진의 공개 파일 id. 대표 사진이 먼저 온다. 옛 core 는 내려주지 않는다. */
  imageFileIds?: string[];
}

/** GET /inventory/skus/:id/stock-summary — 창고 단위 집계. */
export interface SkuStockSummary {
  skuId: string;
  skuName: string;
  skuCode: string;
  totalRealQuantity: number;
  totalReservedQuantity: number;
  totalAvailableQuantity: number;
  warehouseStocks: Array<{
    warehouseId: string;
    warehouseName: string;
    realQuantity: number;
    reservedQuantity: number;
    availableQuantity: number;
  }>;
}

/**
 * GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId 의 details[] 한 행.
 * stock_ledgers 는 location_id 가 NOT NULL 이고 복합 PK 의 일부라 위치 없는 재고 행은 존재할 수 없다.
 */
export interface StockDetailRow {
  locationId: string;
  locationCode: string;
  /** 로케이션 표시명. 옛 core 는 내려주지 않는다. */
  locationName?: string | null;
  stockState: string;
  quantity: number;
}

/** GET /locations/warehouses/:warehouseId?isSystem=true 의 한 행 중 현장에서 쓰는 필드만. */
export interface SystemLocationItem {
  id: string;
  code: string;
  displayName: string;
  systemRole?: string | null;
}

/** GET /inventory/stocks/history 의 한 행(stock_events). 위치는 id 만 온다. */
export interface StockHistoryEvent {
  id: string;
  transitionType: string;
  fromWarehouseId: string | null;
  fromLocationId: string | null;
  fromState: string | null;
  toWarehouseId: string | null;
  toLocationId: string | null;
  toState: string | null;
  quantity: number;
  occurredAt: string;
  reason?: string | null;
  memo?: string | null;
}

export interface SkuWarehouseStock {
  summary: {
    currentQuantity: number;
    availableQuantity: number;
    reservedQuantity: number;
  } | null;
  details: StockDetailRow[];
  /** 등록된 정해진 선반. 없으면 null, 옛 서버는 보내지 않는다. */
  usualShelfId?: string | null;
  usualShelfCode?: string | null;
  canRememberUsual?: boolean;
}
