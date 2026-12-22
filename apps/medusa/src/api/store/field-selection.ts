import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ContainerRegistrationKeys, MedusaError } from '@medusajs/framework/utils';
import { listProductCategoryConfig } from '@medusajs/medusa/api/store/product-categories/query-config';
import { listProductQueryConfig } from '@medusajs/medusa/api/store/products/query-config';
import { listTransformQueryConfig, retrieveTransformQueryConfig } from '@medusajs/medusa/api/store/orders/query-config';

import { defaultStoreCartFields } from './carts/query-config';

/**
 * 스토어 API 의 `fields`·`order` 를 화면이 쓰는 필드로 맞춘다. 목록은 «정확한 경로» 비교다 — `items` 가 있다고
 * `items.x` 가 허용되지 않는다. 목록에 없는 필드는 빼고 경고를 남긴다. 표에 없는 경로는 `fields` 를 무시하고 라우트 기본값을 쓴다.
 * 스토어프론트가 새 필드를 요청하면 여기에 더한다. 라우트 기본값은 코어가 따로 합치므로 요청하지 않아도 나온다.
 */
const CART_FIELDS = [
  ...defaultStoreCartFields,
  'customer_id', 'items', 'items.total', 'items.original_total', 'items.discount_total',
  'items.product.tags', 'items.variant.options', 'items.variant.options.option',
  'items.variant.inventory_quantity', 'items.variant.manage_inventory', 'items.variant.allow_backorder',
  'region', 'promotions', 'customer', 'customer.groups', 'payment_collection.id',
  'shipping_methods', 'shipping_methods.discount_total',
];

const ORDER_FIELDS = [
  ...listTransformQueryConfig.defaults,
  ...retrieveTransformQueryConfig.defaults,
  'customer_id', 'payment_status', 'fulfillment_status',
  'items.metadata', 'items.requires_shipping', 'items.product_type', 'items.product',
  'items.variant.options', 'items.variant.options.option',
  'payment_collections.payment_sessions', 'payment_collections.payment_sessions.data',
];

const PRODUCT_FIELDS = [
  ...listProductQueryConfig.defaults,
  'metadata', 'tags', 'categories', 'categories.id', 'categories.parent_category', 'categories.parent_category.parent_category',
  'variants.id', 'variants.calculated_price', 'variants.inventory_quantity', 'variants.manage_inventory',
  'variants.allow_backorder', 'variants.metadata',
];

const CATEGORY_FIELDS = [...listProductCategoryConfig.defaults, 'is_active', 'parent_category.parent_category'];

const SHIPPING_OPTION_FIELDS = ['id', 'name', 'amount', 'type', 'shipping_profile_id', 'price_type', 'metadata'];

const normalize = (field: string) => field.trim().replace(/^[+\-*\s]+/, '').replace(/\.\*$/, '');
const toSet = (fields: string[]) => new Set(fields.map(normalize));

const RULES: Array<{ path: RegExp; allowed: Set<string> }> = [
  { path: /^\/store\/(carts|customers\/me\/cart)(\/|$)/, allowed: toSet(CART_FIELDS) },
  { path: /^\/store\/(orders|orders-list)(\/|$)/, allowed: toSet(ORDER_FIELDS) },
  { path: /^\/store\/products(\/|$)/, allowed: toSet(PRODUCT_FIELDS) },
  { path: /^\/store\/product-categories(\/|$)/, allowed: toSet(CATEGORY_FIELDS) },
  { path: /^\/store\/shipping-options(\/|$)/, allowed: toSet(SHIPPING_OPTION_FIELDS) },
];

export type FieldSelection = { fields?: string; order?: string; dropped: string[]; allowed?: Set<string> };

export function selectStoreFields(path: string, query: { fields?: string; order?: string }): FieldSelection {
  const allowed = RULES.find((rule) => rule.path.test(path.toLowerCase()))?.allowed;
  const dropped: string[] = [];
  const result: FieldSelection = { dropped, allowed };

  if (query.fields !== undefined) {
    const requested = query.fields.split(',').filter((field) => field.trim() !== '');
    // `-field` 도 목록을 거친다 — 코어는 접두사 없는 필드와 섞이면 `-` 를 떼고 «더한다»
    const kept = requested.filter((field) => allowed?.has(normalize(field)));
    dropped.push(...requested.filter((field) => !kept.includes(field)));
    if (kept.length > 0) result.fields = kept.join(',');
    // 접두사 없는 필드는 «기본값 대신 이것만»이라는 뜻이다 — 전부 빠져도 기본값 전체로 넓히지 않는다
    else if (allowed && requested.some((field) => /^[^+*\-\s]/.test(field) && !field.trim().endsWith('.*'))) result.fields = 'id';
  }

  if (query.order !== undefined) {
    const field = query.order.replace(/^-/, '');
    if (!field.includes('.') || allowed?.has(field)) result.order = query.order;
    else dropped.push(`order:${field}`);
  }
  return result;
}

function readParam(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  // 코어는 원소 하나짜리 배열(`fields[]=a,b`)을 문자열처럼 받는다
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') return value[0];
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `Invalid query parameter: ${key}`);
}

export function storeFieldSelectionMiddleware(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  const query = req.query as Record<string, unknown>;
  // `fields.x=…` 처럼 점이 든 키는 코어가 fields 객체로 합친다 — 화면은 쓰지 않는다
  for (const key of Object.keys(query)) if (/^(fields|order)\./.test(key)) delete query[key];
  const input = { fields: readParam(query, 'fields'), order: readParam(query, 'order') };
  if (input.fields === undefined && input.order === undefined) return next();

  const path = req.originalUrl.split('?')[0];
  const selection = selectStoreFields(path, input);
  for (const key of ['fields', 'order'] as const) {
    if (selection[key] === undefined) delete query[key];
    else query[key] = selection[key];
  }
  // 코어(2.21+)도 라우트마다 허용 목록을 두고, 거기 없는 필드를 오류 없이 뺀다. 우리 목록이 정본이므로 통과시킨 필드는
  // 코어 목록에도 더한다(`allowFields` 미들웨어가 하는 일과 같다) — 안 그러면 화면이 쓰는 깊은 필드가 200 으로 비어 온다.
  if (selection.fields !== undefined && selection.allowed) {
    const allowedByCore = ((req as MedusaRequest & { allowed?: string[] }).allowed ??= []);
    allowedByCore.push(...selection.fields.split(',').map(normalize));
    // 🔧 문서에 없는 내부 속성에 기댄다 — docs/medusa-internal-dependencies.md «스토어 조회의 깊이 제한».
    // 장바구니·주문 라우트는 관계 깊이를 3 으로 막는데 화면은 `*items.variant.options.option`(4)을 쓴다. 코어 라우트의 이 값은
    // 설정으로 못 바꾼다. 여기까지 온 필드는 전부 우리 목록(정확한 경로)을 지난 것이라 깊이 제한이 더 막을 것이 없다.
    delete (req as MedusaRequest & { storeRelationsLimit?: number }).storeRelationsLimit;
  }
  if (selection.dropped.length > 0) {
    req.scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .warn(`[store-fields] 목록에 없는 필드를 뺐습니다: ${path.slice(0, 120)} ${JSON.stringify(selection.dropped.join(',').slice(0, 300))}`);
  }
  return next();
}
