// src/lib/services/products/query-keys.ts
// PIM API 쿼리 키 팩토리

import type { ChannelVariantListQuery } from '@/lib/types/dto/products';

export const productQueryKeys = {
  // 카테고리 관련
  categories: ['categories'] as const,
  categoryTree: (options?: { maxDepth?: number; includeInactive?: boolean }) =>
    [
      ...productQueryKeys.categories,
      'tree',
      options?.maxDepth ?? 'all',
      options?.includeInactive ? 'all-states' : 'active-only',
    ] as const,
  category: (id: string) => [...productQueryKeys.categories, id] as const,
  categoryChildren: (id: string) =>
    [...productQueryKeys.category(id), 'children'] as const,
  categoryPath: (id: string) =>
    [...productQueryKeys.category(id), 'path'] as const,

  // 제품 마스터 관련
  masters: ['masters'] as const,
  mastersList: (query: Record<string, any>) =>
    [...productQueryKeys.masters, 'list', query] as const,
  // 모든 summary-list 쿼리를 한 번에 무효화할 때 쓴다
  mastersSummaryLists: () =>
    [...productQueryKeys.masters, 'summary-list'] as const,
  mastersSummaryList: (query: Record<string, any>) =>
    [...productQueryKeys.mastersSummaryLists(), query] as const,
  mastersBatch: (ids: string[]) =>
    [
      ...productQueryKeys.masters,
      'batch',
      ids.slice().sort().join(','),
    ] as const,
  master: (id: string) => [...productQueryKeys.masters, id] as const,
  masterPricePreview: (id: string) =>
    [...productQueryKeys.master(id), 'price-preview'] as const,
  myDraftsLists: ['product-versions', 'my-drafts'] as const,
  myDrafts: (query: Record<string, any>) =>
    [...productQueryKeys.myDraftsLists, query] as const,

  // 제품 변형 관련
  variants: ['variants'] as const,
  variantsByMaster: (masterId: string, query: Record<string, any>) =>
    [...productQueryKeys.variants, 'master', masterId, query] as const,
  variantsByMasterVersion: (
    masterId: string,
    versionId: string,
    query: Record<string, any>
  ) =>
    [
      ...productQueryKeys.variants,
      'master',
      masterId,
      'version',
      versionId,
      query,
    ] as const,
  variant: (id: string) => [...productQueryKeys.variants, id] as const,
  variantPrice: (id: string) =>
    [...productQueryKeys.variant(id), 'price'] as const,
  variantsBatch: (ids: string[]) =>
    [
      ...productQueryKeys.variants,
      'batch',
      ids.slice().sort().join(','),
    ] as const,

  // 판매 채널 관련
  channels: ['channels'] as const,
  channelsList: (query: Record<string, any>) =>
    [...productQueryKeys.channels, 'list', query] as const,
  activeChannels: () => [...productQueryKeys.channels, 'active'] as const,
  channel: (id: string) => [...productQueryKeys.channels, id] as const,
  channelsByType: (type: string) =>
    [...productQueryKeys.channels, 'type', type] as const,

  // 배너 그룹 관련
  bannerGroups: ['banner-groups'] as const,
  bannerGroupsList: (query: object) =>
    [...productQueryKeys.bannerGroups, 'list', query] as const,
  bannerGroup: (id: string) => [...productQueryKeys.bannerGroups, id] as const,

  // 배너 관련
  banners: ['banners'] as const,
  bannersByGroup: (groupId: string) =>
    [...productQueryKeys.banners, 'group', groupId] as const,
  banner: (id: string) => [...productQueryKeys.banners, id] as const,

  // 공지사항 관련
  notices: ['notices'] as const,
  noticesList: <T extends object>(query: T) =>
    [...productQueryKeys.notices, 'list', query] as const,
  notice: (id: string) => [...productQueryKeys.notices, id] as const,

  shopListings: ['shop-listings'] as const,
  shopListingsList: <T extends object>(query: T) =>
    [...productQueryKeys.shopListings, 'list', query] as const,
  shopListing: (id: string) => [...productQueryKeys.shopListings, id] as const,

  almondTemplates: ['almond-templates'] as const,
  almondTemplate: (id: string) => ['almond-templates', id] as const,
  almondTemplateCategories: ['almond-template-categories'] as const,
  printOptions: (kind: string, width: number, height: number) =>
    ['print-catalog', 'options', kind, width, height] as const,

  sitePopups: ['site-popups'] as const,
  sitePopupsList: <T extends object>(query: T) =>
    [...productQueryKeys.sitePopups, 'list', query] as const,
  sitePopup: (id: string) => [...productQueryKeys.sitePopups, id] as const,

  interiorTours: ['interior-tours'] as const,
  interiorTourCategories: ['interior-tour-categories'] as const,
  interiorTourContacts: ['interior-tour-contacts'] as const,

  topNotices: ['top-notices'] as const,
  topNoticesList: <T extends object>(query: T) =>
    [...productQueryKeys.topNotices, 'list', query] as const,

  seasonThemes: ['season-themes'] as const,

  // 태그 그룹 관련
  tagGroups: ['tag-groups'] as const,
  tagGroupsList: (query: object) =>
    [...productQueryKeys.tagGroups, 'list', query] as const,
  tagGroup: (id: string) => [...productQueryKeys.tagGroups, id] as const,

  // 가격 관리 관련
  pricingVersion: (versionId: string) =>
    ['pricing', 'versions', versionId] as const,
  pricingVersionRules: (versionId: string) =>
    [...productQueryKeys.pricingVersion(versionId), 'rules'] as const,
  pricingVersionPriceSet: (versionId: string, variantId: string) =>
    [
      ...productQueryKeys.pricingVersion(versionId),
      'price-set',
      variantId,
    ] as const,
  pricingVersionQuantityDiscount: (versionId: string) =>
    [...productQueryKeys.pricingVersion(versionId), 'quantity-discount'] as const,
  pricingMasterRules: (masterId: string) =>
    ['pricing', 'masters', masterId, 'rules'] as const,
  pricingMasterPriceSet: (masterId: string, variantId: string) =>
    ['pricing', 'masters', masterId, 'price-set', variantId] as const,

  // 버전 관련
  masterVersions: (masterId: string) => ['master-versions', masterId] as const,
  activeVersion: (masterId: string) =>
    ['master-versions', masterId, 'active'] as const,
  versionDetail: (masterId: string, versionId: string) =>
    ['master-versions', masterId, 'detail', versionId] as const,
  versionAddons: (masterId: string, versionId: string) =>
    [...productQueryKeys.versionDetail(masterId, versionId), 'addons'] as const,
  addonRecommendations: (masterId: string) =>
    ['master-versions', masterId, 'addon-recommendations'] as const,
  versionDetailRaw: (masterId: string, versionId: string) =>
    [...productQueryKeys.versionDetail(masterId, versionId), 'raw'] as const,

  // 채널 리스팅 관련
  channelListing: (id: string) => ['channel-listings', id] as const,
  channelVariantList: (query: ChannelVariantListQuery) =>
    ['channel-listings', 'variants', query] as const,

  // 채널 카테고리 관련
  channelCategories: ['channel-categories'] as const,
  channelCategory: (id: string) => ['channel-categories', id] as const,

  // 감사 로그 관련
  auditLogs: (params: { page: number; limit: number; action?: string }) =>
    ['audit', 'list', params] as const,
  auditProduct: (masterId: string) => ['audit', 'product', masterId] as const,

  // 프리필 양식(대량등록 재출력) 관련
  formExports: ['product-forms'] as const,
  formExport: (exportId: string) =>
    [...productQueryKeys.formExports, exportId] as const,
  formExportList: (page: number, limit: number) =>
    [...productQueryKeys.formExports, 'list', page, limit] as const,

  // 일괄 등록/수정 세션 관련
  bulkSessions: ['product-bulk-sessions'] as const,
  bulkSessionList: (page: number, limit: number) =>
    [...productQueryKeys.bulkSessions, 'list', page, limit] as const,
  bulkSession: (id: string) => [...productQueryKeys.bulkSessions, id] as const,
  bulkSessionItems: (id: string, query: Record<string, unknown>) =>
    [...productQueryKeys.bulkSession(id), 'items', query] as const,
  bulkSessionUndecided: (id: string) =>
    [...productQueryKeys.bulkSession(id), 'undecided'] as const,
  bulkSessionImages: (id: string, query: Record<string, unknown>) =>
    [...productQueryKeys.bulkSession(id), 'images', query] as const,
} as const;
