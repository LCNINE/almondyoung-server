import { selectStoreFields } from '../field-selection';

/** 스토어프론트가 실제로 보내는 fields 문자열. 새 요청을 더하면 여기와 field-selection.ts 에 함께 더한다. */
const L="*variants.calculated_price,+variants.inventory_quantity,+variants.manage_inventory,+variants.allow_backorder,+variants.metadata,*variants.options,+metadata,+tags,";
const CART="*items, +items.requires_shipping, +items.product_type, *region, *items.product, *items.product.metadata, +items.product.shipping_profile.id, *items.variant, *items.variant.options, *items.variant.options.option, +items.variant.inventory_quantity, +items.variant.manage_inventory, +items.variant.allow_backorder, *items.thumbnail, *items.metadata, +items.total, +items.original_total, +items.compare_at_unit_price, *promotions, *shipping_methods, *customer, *customer.groups, customer_id, +payment_collection.id, +currency_code, +item_subtotal, +shipping_total, +total, +discount_total, +original_item_subtotal, +original_item_total";
const CHK="*items, +items.requires_shipping, +items.product_type, *items.product, *items.product.metadata, +items.product.shipping_profile.id, *items.product.tags, *items.variant, *items.variant.options, *items.variant.options.option, +items.variant.inventory_quantity, +items.variant.manage_inventory, +items.variant.allow_backorder, *region, *customer, *shipping_methods, *promotions, +item_subtotal, +shipping_total, +total, +discount_total, +items.discount_total, +shipping_methods.discount_total, +payment_collection.id, +currency_code";
const STOREFRONT_REQUESTS: Array<[string, string, string, string]> = [
['주문 목록 orders.ts:61','orders','list',"id,display_id,status,fulfillment_status,payment_status,created_at,updated_at,total,currency_code,metadata,*items,*items.adjustments,*items.tax_lines,+items.requires_shipping,+items.product_type,*items.variant,*items.variant.product,*items.variant.options,*items.variant.options.option,*payment_collections,*payment_collections.payment_sessions,+payment_collections.payment_sessions.data"],
['주문 상세 orders.ts:139','orders','retrieve',"+customer_id,+metadata,+items.metadata,+items.requires_shipping,+items.product_type,*items.variant.options,*items.variant.options.option,+payment_collections.payment_sessions.data"],
['주문 orders.ts:224','orders','list',"*items,+items.metadata,*items.variant,*items.product"],
['주문 customer.ts:259','orders','list',"*items,*items.variant,*items.variant.product,*items.variant.options,*items.variant.options.option,*shipping_address,*billing_address"],
['다운로드 load-pending-orders','orders','list',"id,display_id,status,payment_status,created_at,metadata,*items,+items.requires_shipping,+items.product_type"],
['문의 inquiry-target-data:22','orders','list',"id,display_id,created_at,*items,*items.variant,*items.variant.product"],
['장바구니 cart.ts:35','carts','retrieve',CART],
['체크아웃 checkout/page.tsx:22','carts','retrieve',CHK],
['재주문 cart.ts:438','carts','retrieve',"id,region_id,*items,*items.variant"],
['장바구니 cart.ts:515','carts','retrieve',"id,customer_id"],
['장바구니 cart.ts:696','carts','retrieve',"id,*items,*items.variant,*items.metadata,+shipping_methods"],
['결제 콜백 actions.ts:49','carts','retrieve',"+items,+items.requires_shipping,+items.product_type,+items.product.shipping_profile.id,+shipping_methods,+shipping_methods.shipping_option_id,+shipping_methods.amount"],
['결제 콜백 actions.ts:191','carts','retrieve',"+completed_at"],
['상품 products.ts:50','products','list',"*variants.calculated_price,+variants.inventory_quantity,*variants.options,+variants.manage_inventory,+variants.allow_backorder,+variants.metadata,*options,+metadata"],
['상품 목록 product-fields','products','list',L],
['상품 목록+카테고리','products','list',L+"*categories,"],
['상품 products.ts:276','products','list',"id,+metadata,categories.id"],
['상품 상세 page.tsx:27','products','list',L+"*categories,*categories.parent_category,*categories.parent_category.parent_category"],
['상품 cart.ts:180','products','list',"id,variants.id,+variants.inventory_quantity,+variants.manage_inventory,+variants.allow_backorder,+variants.metadata"],
['상품 sitemap:43','products','list',"handle,updated_at,*metadata"],
['상품 문의 :60','products','list',"id,title,thumbnail,metadata"],
['카테고리 :18','product-categories','list',"id,parent_category_id,metadata"],
['카테고리 :48','product-categories','list',"+is_active, *category_children, *parent_category, *parent_category.parent_category"],
['카테고리 :80','product-categories','list',"*category_children,*parent_category,*parent_category.parent_category"],
['카테고리 sitemap:68','product-categories','list',"id,handle,updated_at,metadata,parent_category_id"],
['배송옵션','shipping-options','list',"id,name,amount,type,shipping_profile_id"],
];

const select = (path: string, fields?: string, order?: string) => selectStoreFields(path, { fields, order });

describe('selectStoreFields', () => {
  it.each(STOREFRONT_REQUESTS)('%s — 화면이 쓰는 필드는 하나도 빠지지 않는다', (_name, resource, _kind, fields) => {
    const result = select(`/store/${resource}`, fields);
    expect(result.dropped).toEqual([]);
    expect(result.fields).toBe(fields.replace(/,$/, ''));
  });

  it.each(['/store/orders-list', '/store/orders/order_1'])('%s 도 주문 목록을 쓴다', (path) => {
    expect(select(path, '+items.variant.options.option').dropped).toEqual([]);
  });

  it.each([
    ['/store/products', 'id,sales_channels.name'],
    ['/store/products', '*sales_channels'],
    ['/store/products', 'sales_channels.*'],
    ['/store/products', 'id,-sales_channels.name'],
    ['/store/products', 'id, +sales_channels.name'],
    ['/STORE/Products', 'id,sales_channels.name'],
    ['/store/products/prod_1', 'id,variants.prices.amount'],
    ['/store/orders', 'id,customer.groups'],
    ['/store/carts/cart_1', 'id,region.orders'],
  ])('%s?fields=%s — 목록 밖 필드는 뺀다', (path, fields) => {
    const result = select(path, fields);
    expect(result.dropped).toHaveLength(1);
    expect(result.fields ?? 'id').toBe('id');
  });

  it('표에 없는 경로는 fields 를 무시하고 라우트 기본값을 쓴다', () => {
    expect(select('/store/regions', 'id,orders.id')).toEqual({ dropped: ['id', 'orders.id'] });
  });

  it('고른 필드가 전부 빠져도 기본값 전체로 넓히지 않는다', () => {
    expect(select('/store/products', 'sales_channels.name').fields).toBe('id');
    expect(select('/store/products', '+sales_channels.name').fields).toBeUndefined();
  });

  it('order 는 자기 필드나 목록에 있는 경로만', () => {
    expect(select('/store/orders', undefined, '-created_at').order).toBe('-created_at');
    expect(select('/store/products', undefined, '-sales_channels.name').order).toBeUndefined();
  });
});
