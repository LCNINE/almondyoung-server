// src/lib/api/domains/products/index.ts
// Products 도메인 통합 클라이언트

import {
  almondTemplateCategoriesClient,
  almondTemplatesClient,
} from './almond-templates.client';
import { auditClient } from './audit.client';
import { bannerGroupsClient } from './banner-groups.client';
import { bannersClient } from './banners.client';
import { noticesClient } from './notices.client';
import { shopListingsClient } from './shop-listings.client';
import { sitePopupsClient } from './site-popups.client';
import { interiorToursClient } from './interior-tours.client';
import { topNoticesClient } from './top-notices.client';
import { seasonThemesClient } from './season-themes.client';
import { bulkClient } from './bulk.client';
import { bulkSessionClient } from './bulk-session.client';
import { categoriesClient } from './categories.client';
import { channelsClient } from './channels.client';
import { formExportClient } from './form-export.client';
import { mastersClient } from './masters.client';
import { pricingClient } from './pricing.client';
import { printCatalogClient } from './print-catalog.client';
import { tagsClient } from './tags.client';
import { variantsClient } from './variants.client';
import { versionsClient } from './versions.client';

export const products = {
  categories: categoriesClient,
  masters: mastersClient,
  variants: variantsClient,
  channels: channelsClient,
  bannerGroups: bannerGroupsClient,
  banners: bannersClient,
  notices: noticesClient,
  shopListings: shopListingsClient,
  almondTemplates: almondTemplatesClient,
  almondTemplateCategories: almondTemplateCategoriesClient,
  sitePopups: sitePopupsClient,
  interiorTours: interiorToursClient,
  topNotices: topNoticesClient,
  seasonThemes: seasonThemesClient,
  tags: tagsClient,
  pricing: pricingClient,
  printCatalog: printCatalogClient,
  versions: versionsClient,
  bulk: bulkClient,
  bulkSession: bulkSessionClient,
  formExport: formExportClient,
  audit: auditClient,
};

export { categoriesClient } from './categories.client';
export { mastersClient } from './masters.client';
export { variantsClient } from './variants.client';
export { channelsClient } from './channels.client';
export { bannerGroupsClient } from './banner-groups.client';
export { bannersClient } from './banners.client';
export { noticesClient } from './notices.client';
export { shopListingsClient } from './shop-listings.client';
export { almondTemplatesClient } from './almond-templates.client';
export { sitePopupsClient } from './site-popups.client';
export { interiorToursClient } from './interior-tours.client';
export { topNoticesClient } from './top-notices.client';
export { tagsClient } from './tags.client';
export { pricingClient } from './pricing.client';
export { printCatalogClient } from './print-catalog.client';
export { versionsClient } from './versions.client';
export { bulkClient } from './bulk.client';
export { bulkSessionClient } from './bulk-session.client';
export { formExportClient } from './form-export.client';
export { auditClient } from './audit.client';
