import { filterMenuItems } from '@/lib/auth/screen-access';
import {
  getActiveMenuAndItem,
  getFirstPagePath,
  getMenuById,
  mainMenus,
  menuLabel,
  type MenuItem,
} from './menu';

describe('admin menu navigation', () => {
  it('CS 주문조회를 첫 화면으로 열고 메뉴 선택을 유지한다', () => {
    expect(getFirstPagePath('customer-service')).toBe('/cs');
    expect(getActiveMenuAndItem('/cs')).toEqual({
      menuId: 'customer-service',
      itemId: 'cs-order-lookup',
    });
    expect(getActiveMenuAndItem('/cs/management')).toEqual({
      menuId: 'customer-service',
      itemId: 'cs-management',
    });
    expect(getMenuById('customer-service')?.children).toContainEqual(
      expect.objectContaining({
        id: 'cs-management',
        path: '/cs/management',
      })
    );
  });
  it('자사몰 관리는 존재하는 첫 하위 페이지로 이동한다', () => {
    const path = getFirstPagePath('own-mall');

    expect(path).toBe('/mall/marketing/messages');
    expect(getActiveMenuAndItem(path!)).toEqual({
      menuId: 'own-mall',
      itemId: 'messages',
    });
  });

  it('places product management immediately before inventory management', () => {
    const productMenuIndex = mainMenus.findIndex(
      (menu) => menu.id === 'product-management'
    );
    const inventoryMenuIndex = mainMenus.findIndex(
      (menu) => menu.id === 'inventory-product'
    );

    expect(productMenuIndex).toBeGreaterThanOrEqual(0);
    expect(inventoryMenuIndex).toBe(productMenuIndex + 1);
    expect(mainMenus[productMenuIndex]).toMatchObject({
      title: '상품관리',
      defaultPath: '/mall/products-list',
    });
    expect(mainMenus[inventoryMenuIndex]).toMatchObject({
      title: '재고관리',
    });
  });

  it('moves mall product pages under product management', () => {
    expect(getFirstPagePath('product-management')).toBe('/mall/products-list');
    expect(getActiveMenuAndItem('/mall/products-list')).toEqual({
      menuId: 'product-management',
      itemId: 'product-list',
    });
    expect(getActiveMenuAndItem('/mall/products-list/master-1')).toEqual({
      menuId: 'product-management',
      itemId: 'product-list',
    });
    expect(getActiveMenuAndItem('/mall/categories')).toEqual({
      menuId: 'product-management',
      itemId: 'product-category',
    });
  });

  it('keeps own mall non-product pages under own mall management', () => {
    const ownMallMenu = getMenuById('own-mall');

    expect(ownMallMenu?.children.some((item) => item.id === 'products')).toBe(
      false
    );
    expect(getActiveMenuAndItem('/mall/banner-groups')).toEqual({
      menuId: 'own-mall',
      itemId: 'banner-groups',
    });
  });

  it('keeps inventory pages under renamed inventory management', () => {
    const inventoryMenu = getMenuById('inventory-product');

    expect(inventoryMenu?.title).toBe('재고관리');
    expect(getActiveMenuAndItem('/inventory/status')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-status',
    });
    expect(getActiveMenuAndItem('/inventory/status/events')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-stock-events',
    });
    expect(getActiveMenuAndItem('/inventory/status/events/detail')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-stock-events',
    });
    expect(getActiveMenuAndItem('/inventory/status/other')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-status',
    });
  });

  it.each([
    [['inventory.stock.read'], ['입출고 목록', '입고 대기']],
    [['inventory.device_work.read'], ['기기 확인할 일']],
    [['inventory.master.read'], undefined],
  ])('상품 입출고는 %j 권한이면 %j 만 보인다', (held, titles) => {
    const inout = filterMenuItems(
      getMenuById('inventory-product')?.children ?? [],
      new Set(held)
    ).find((group) => group.id === 'product-inout');

    expect(inout?.children?.map((item) => item.title)).toEqual(titles);
  });

  it('상품 입출고는 입출고 목록, 입고 대기, 기기 확인할 일 순서다', () => {
    const inout = getMenuById('inventory-product')?.children.find(
      (group) => group.id === 'product-inout'
    );

    expect(inout?.children?.map((item) => [item.title, item.path])).toEqual([
      ['입출고 목록', '/inventory/status/events'],
      ['입고 대기', '/inventory/inbound'],
      ['기기 확인할 일', '/inventory/device-work'],
    ]);
  });

  it('종료된 로고 공모전 메뉴를 노출하지 않는다', () => {
    expect(getMenuById('logo-contest')).toBeNull();
    expect(getActiveMenuAndItem('/logo-contest')).toEqual({
      menuId: null,
      itemId: null,
    });
  });

  it('재고관리 아래에 보충 제안이 발주관리 바로 다음, 보충 규칙이 그 다음에 있다', () => {
    expect(getActiveMenuAndItem('/inventory/replenishment')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-replenishment',
    });
    // 하위 경로다 — 접두어 매칭이 `inventory-replenishment` 로 먼저 걸리면 안 된다.
    expect(getActiveMenuAndItem('/inventory/replenishment/rules')).toEqual({
      menuId: 'inventory-product',
      itemId: 'inventory-replenishment-rules',
    });
    const inventory = getMenuById('inventory-product');
    const ids = (inventory?.children ?? [])
      .flatMap((group) => group.children ?? [])
      .map((item) => item.id);
    expect(ids.indexOf('inventory-replenishment')).toBe(
      ids.indexOf('inventory-purchase-orders') + 1
    );
    expect(ids.indexOf('inventory-replenishment-rules')).toBe(
      ids.indexOf('inventory-replenishment') + 1
    );
  });

  it('주문/출고관리는 STEP 1~4 순서로 짜여 있다', () => {
    const tree = (items: MenuItem[]): unknown[] =>
      items.map((item) =>
        item.children
          ? [menuLabel(item), tree(item.children)]
          : [menuLabel(item), item.path]
      );

    expect(tree(getMenuById('order-shipment')?.children ?? [])).toEqual([
      ['송장번호 업로드', '/order/waybill-upload'],
      ['주문내역 목록', '/order/history'],
      [
        'STEP 1. 주문접수 단계',
        [
          ['1-1. 주문입력', '/order/input'],
          ['1-2. 자동매칭', '/order/matching'],
          ['1-3. 묶음정리', '/order/consolidation'],
        ],
      ],
      [
        'STEP 2. 추가 확인 단계',
        [['2-1. 배송메시지 확인', '/order/delivery-messages']],
      ],
      ['STEP 3. 송장생성 단계', [['3-1. 송장 출력', '/order/waybill-issue']]],
      [
        'STEP 4. 상품발송 단계',
        [
          ['4-1. 출고 진행', '/order/outbound-batches'],
          ['4-2. 발송 확인', '/order/stall-board?stage=track'],
        ],
      ],
      [
        '조회',
        [
          ['상자 찾기', '/order/fulfillments'],
          ['정체 보드', '/order/stall-board'],
          ['위탁 송장 조회', '/order/consignment-waybills'],
          ['와우프레스 발주', '/order/print-orders'],
          ['이벤트 실패', '/events/failures'],
        ],
      ],
    ]);
  });

  it('menuLabel 은 단계·번호가 없으면 제목을 그대로 쓴다', () => {
    expect(menuLabel({ id: 'a', title: '제목' })).toBe('제목');
    expect(menuLabel({ id: 'a', title: '제목', step: 2 })).toBe('STEP 2. 제목');
    expect(menuLabel({ id: 'a', title: '제목', no: '2-1' })).toBe('2-1. 제목');
  });

  it('활성 메뉴를 경로와 쿼리로 가린다', () => {
    const order = (itemId: string) => ({ menuId: 'order-shipment', itemId });

    expect(getActiveMenuAndItem('/order/input/upload')).toEqual(
      order('order-input')
    );
    expect(getActiveMenuAndItem('/order/stall-board', 'stage=track')).toEqual(
      order('delivery-check')
    );
    expect(getActiveMenuAndItem('/order/stall-board', '?stage=track')).toEqual(
      order('delivery-check')
    );
    expect(getActiveMenuAndItem('/order/stall-board')).toEqual(
      order('stall-board')
    );
    expect(getActiveMenuAndItem('/order/stall-board', 'stage=reserve')).toEqual(
      order('stall-board')
    );
    expect(getActiveMenuAndItem('/order/fulfillments/abc')).toEqual(
      order('fulfillments')
    );
    expect(getActiveMenuAndItem('/events/failures')).toEqual(
      order('event-failures')
    );
  });

  it('숨긴 개발용 화면은 메뉴에 없다', () => {
    const paths = new Set<string>();
    const collect = (items: MenuItem[]) => {
      for (const item of items) {
        if (item.path) {
          paths.add(item.path);
        }
        collect(item.children ?? []);
      }
    };
    collect(mainMenus.flatMap((menu) => menu.children));

    for (const hidden of [
      '/order/regional-invoice',
      '/order/location-optimization',
    ]) {
      expect(paths.has(hidden)).toBe(false);
    }
  });

  it.each([
    [
      'inventory-product',
      [
        ['재고 상품 관리', 5],
        ['상품 입출고', 3],
        ['바코드 관리', 2],
        ['창고 재고 관리', 5],
        ['입고예정일 관리', 1],
        ['공급처 발주', 5],
        ['재고 조사', 1],
        ['상품 매칭', 3],
        ['실측·3D', 2],
      ],
    ],
    [
      'product-management',
      [
        ['상품', 5],
        ['분류·태그', 2],
        ['채널 노출', 2],
        ['디지털 상품', 2],
        ['기록·휴지통', 2],
      ],
    ],
  ])(
    '%s 는 묶음으로 나뉘고 화면이 없는 항목은 준비중으로만 남는다',
    (id, groups) => {
      const children = getMenuById(id)?.children ?? [];
      const leaves = children.flatMap((group) => group.children ?? []);

      expect(
        children.map((group) => [group.title, group.children?.length])
      ).toEqual(groups);
      expect(
        leaves.every(
          (item) => Boolean(item.path) !== Boolean(item.isComingSoon)
        )
      ).toBe(true);
    }
  );
});
