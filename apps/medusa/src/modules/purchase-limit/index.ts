import { Module } from '@medusajs/framework/utils';
import PurchaseLimitModuleService from './service';

export const PURCHASE_LIMIT_MODULE = 'purchaseLimit';

export default Module(PURCHASE_LIMIT_MODULE, {
  service: PurchaseLimitModuleService,
});
