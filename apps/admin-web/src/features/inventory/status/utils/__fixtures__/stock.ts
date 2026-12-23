import type {
  LocationDto,
  SkuResponseDto,
  StockSummaryByGroupResponseDto,
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';

export const sku = (
  over: Partial<StockSummaryGroupSkuDto> = {}
): StockSummaryGroupSkuDto => ({
  skuId: 'sku-1',
  skuName: '필튜브',
  skuCode: '11734',
  warehouseId: 'w-1',
  warehouseName: '부천 물류창고',
  shelfPosition: 'CC-03-02',
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
  variantIds: [],
  stockType: 'physical',
  barcodes: [],
  currentQuantity: 1500,
  onHandQuantity: 1500,
  availableQuantity: 1500,
  unshippedQuantity: 0,
  shortageQuantity: 0,
  safetyStock: null,
  belowSafetyStock: false,
  unitPrice: null,
  unitCost: null,
  incomingDate: null,
  incomingApproximate: false,
  incomingQuantity: 0,
  ...over,
});

export const group = (
  over: Partial<StockSummaryGroupDto> = {}
): StockSummaryGroupDto => ({
  groupId: 'g-1',
  groupName: '케이스 땅콩 브러쉬',
  groupCode: 'PN00389',
  imageFileId: null,
  masterId: null,
  registeredAt: '2026-03-11T15:30:00.000Z',
  supplierName: '공급처 A',
  skus: [sku()],
  ...over,
});

export const stockPage = (
  data: StockSummaryGroupDto[],
  over: { total?: number; totalCostAmount?: number | null } = {}
): StockSummaryByGroupResponseDto => ({
  data,
  total: over.total ?? data.length,
  page: 1,
  limit: 20,
  summary: {
    unshippedProducts: 0,
    shortageQuantity: 0,
    shortageOptions: 0,
    belowSafetyOptions: 0,
    emptyOptions: 0,
    totalQuantity: 3205,
    totalCostAmount: over.totalCostAmount ?? null,
  },
});

export const skuDetail = (
  over: Partial<SkuResponseDto> = {}
): SkuResponseDto => ({
  id: 'sku-1',
  name: '화이트',
  code: 'C-1',
  stockType: 'physical',
  barcodes: [],
  suppliers: [],
  categoryNames: [],
  expiryDateManagement: false,
  manufacturingDateManagement: false,
  isGeneralInventory: false,
  isDeleted: false,
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

export const locationRow = (id: string, code: string): LocationDto => ({
  id,
  warehouseId: 'w-1',
  code,
  locationType: 'zone',
  displayName: code,
  capacityLimit: null,
  fifoRank: null,
  isExpirySeparated: false,
  isActive: true,
  isSystem: false,
  systemRole: null,
  notes: null,
  createdAt: '',
  updatedAt: '',
  rackId: null,
  binIdentifier: null,
});
