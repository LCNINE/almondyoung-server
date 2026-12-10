jest.mock('../../adapters/medusa/medusa.client', () => ({
  MedusaClient: class MedusaClient {},
}));

import { CHANNEL_PRODUCT_IDENTIFICATION_FAILED } from './channel-order-provider.interface';
import { ORDER_STREAM } from '@packages/event-contracts/streams';

import { MedusaOrderSource } from './medusa-order.source';
import { ChannelOrderTranslator } from './channel-order.translator';
import { ChannelLineIdentityResolver } from './channel-line-identity.resolver';
import { createOrderProvider } from './translating-order.provider';

/**
 * Medusa 는 `lineIdentity: 'embedded'` 라 채널 리스팅 조회를 타지 않는다. 조회 클라이언트를
 * "부르면 터지는" 스텁으로 두어 그 사실 자체를 검증한다 — 수집 경로가 Core 를 부르기 시작하면
 * 이 스펙들이 먼저 깨진다.
 */
const listingClientThatMustNotBeCalled = {
  resolveByChannelCode: () => {
    throw new Error('Medusa 수집은 채널 리스팅 조회를 타면 안 된다 (lineIdentity=embedded)');
  },
} as never;

const makeProvider = (client: unknown) =>
  createOrderProvider(
    new MedusaOrderSource(client as never),
    new ChannelOrderTranslator(new ChannelLineIdentityResolver(listingClientThatMustNotBeCalled)),
  );

describe('Medusa order collection (source + translator)', () => {
  it('builds a Payment Accepted order candidate from an authorized Medusa order', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_auth_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 12000,
          subtotal: 10000,
          shipping_total: 2000,
          discount_total: 0,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:05:00.000Z',
          items: [
            {
              id: 'item_1',
              title: 'Product',
              quantity: 2,
              unit_price: 5000,
              variant_id: 'variant_1',
              variant: {
                metadata: { pimVariantId: 'pim_variant_1' },
                product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010-0000-0000',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '101',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toHaveLength(0);
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      externalOrderId: 'order_auth_1',
      sourceUpdatedAt: '2026-05-26T01:05:00.000Z',
      createPayload: {
        externalOrderId: 'order_auth_1',
        salesChannel: 'medusa',
        status: 'confirmed',
        totalAmount: 12000,
      },
    });
    expect(result.orders[0].createPayload.items[0]).toMatchObject({
      orderItemId: 'item_1',
      channelProductId: 'variant_1',
    });
    expect(ORDER_STREAM.events.OrderCreated.schema!.parse(result.orders[0].createPayload)).toEqual(
      result.orders[0].createPayload,
    );
    // 해시 입력 불변식 (#643 FIX C/D): Medusa 는 취소 라인 개념이 없어 `changes` 의 세 값이
    // `createPayload` 의 세 값과 같다. 이것이 깨지면 배포 직후 한 주기의 Medusa 주문이 전부
    // `collected_order_modification_not_accepted` 로 격리되고, 그 사유는 replay 가 거부한다.
    expect(result.orders[0].changes).toEqual({
      items: result.orders[0].createPayload.items,
      shippingAddress: result.orders[0].createPayload.shippingAddress,
      totalAmount: result.orders[0].createPayload.totalAmount,
    });
    // 닫힌 창 계약도 타지 않는다 — 워터마크 계산이 예전 그대로여야 한다 (FIX F).
    expect(result.completedWindowEnd).toBeUndefined();
  });

  it('does not manufacture a Medusa channelProductId from the line item ID', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_without_variant_id',
          payment_status: 'authorized',
          currency_code: 'KRW',
          total: 1000,
          subtotal: 1000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-07-14T01:00:00.000Z',
          updated_at: '2026-07-14T01:05:00.000Z',
          items: [
            {
              id: 'item_without_variant_id',
              title: 'Legacy product',
              quantity: 1,
              unit_price: 1000,
              variant: {
                metadata: { pimVariantId: 'pim-variant-1' },
                product: { metadata: { pimMasterId: 'master-1', pimVersionId: 'version-1' } },
              },
            },
          ],
          shipping_address: {},
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).toMatchObject({ orderItemId: 'item_without_variant_id' });
    expect(item).not.toHaveProperty('channelProductId');
    expect(ORDER_STREAM.events.OrderCreated.schema!.parse(result.orders[0].createPayload)).toEqual(
      result.orders[0].createPayload,
    );
  });

  it('수집 시 라인의 fulfillmentKind/requiresShipping 을 보존한다 (디지털 라인은 requiresShipping=false)', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_mixed_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_phys',
              title: 'Physical',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_phys',
              variant: {
                metadata: { pimVariantId: 'pv_phys' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
            {
              id: 'item_dig',
              title: 'E-book',
              quantity: 1,
              unit_price: 0,
              variant_id: 'v_dig',
              requires_shipping: false,
              variant: {
                metadata: { pimVariantId: 'pv_dig' },
                product: {
                  metadata: {
                    pimMasterId: 'm2',
                    pimVersionId: 'ver2',
                    fulfillmentKind: 'digital',
                    requiresShipping: false,
                  },
                },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const items = result.orders[0].createPayload.items;
    const phys = items.find((i) => i.orderItemId === 'item_phys');
    const dig = items.find((i) => i.orderItemId === 'item_dig');

    expect(phys).toMatchObject({ fulfillmentKind: 'physical', requiresShipping: true });
    expect(dig).toMatchObject({ fulfillmentKind: 'digital', requiresShipping: false });
  });

  it('carries line metadata.almond_design_id into the OrderCreated line', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { almond_design_id: '0b7c1d2e-4f5a-4b6c-8d7e-9f0a1b2c3d4e' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item.almondDesignId).toBe('0b7c1d2e-4f5a-4b6c-8d7e-9f0a1b2c3d4e');
  });

  it('buildLine maps addon_group and addon_of to addonGroupKey/addonOfKey', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { addon_group: '1a2b3c4d-1111-4222-8333-444455556666', addon_of: '9f8e7d6c-1111-4222-8333-444455556666' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item.addonGroupKey).toBe('1a2b3c4d-1111-4222-8333-444455556666');
    expect(item.addonOfKey).toBe('9f8e7d6c-1111-4222-8333-444455556666');
  });

  it('drops non-uuid addon_group and addon_of', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { addon_group: 'abc', addon_of: 'a'.repeat(36) },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).not.toHaveProperty('addonGroupKey');
    expect(item).not.toHaveProperty('addonOfKey');
  });

  it('drops shape-valid but contract-invalid uuids in addon_group and addon_of', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { addon_group: '12345678-1234-1234-1234-123456789abc', addon_of: '12345678-1234-1234-1234-123456789abc' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).not.toHaveProperty('addonGroupKey');
    expect(item).not.toHaveProperty('addonOfKey');
  });

  it('carries line metadata.print_file_id into the OrderCreated line', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { print_file_id: '019d0000-0000-7000-8000-00000000f11e' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item.printFileId).toBe('019d0000-0000-7000-8000-00000000f11e');
    expect(item.almondDesignId).toBeUndefined();
  });

  it('drops a non-uuid almond_design_id', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { almond_design_id: 'abc' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).not.toHaveProperty('almondDesignId');
  });

  it('drops a 36-char non-uuid almond_design_id', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { almond_design_id: 'a'.repeat(36) },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).not.toHaveProperty('almondDesignId');
  });

  it('accepts an uppercase uuid and keeps almondDesignId out of the change-hash input', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_almond_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_almond',
              title: 'Business card',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_card',
              metadata: { almond_design_id: '0B7C1D2E-4F5A-4B6C-8D7E-9F0A1B2C3D4E' },
              variant: {
                metadata: { pimVariantId: 'pv_card' },
                product: { metadata: { pimMasterId: 'm1', pimVersionId: 'ver1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item.almondDesignId).toBe('0B7C1D2E-4F5A-4B6C-8D7E-9F0A1B2C3D4E');
    const changeItem = result.orders[0].changes.items[0];
    expect(changeItem).not.toHaveProperty('almondDesignId');
  });

  it('line item requires_shipping 이 있으면 product metadata 보다 fulfillmentKind 판별에 우선한다', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_physical_snapshot_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 10000,
          subtotal: 10000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-06-24T01:00:00.000Z',
          updated_at: '2026-06-24T01:05:00.000Z',
          items: [
            {
              id: 'item_phys_snapshot',
              title: 'Physical item before product edit',
              quantity: 1,
              unit_price: 10000,
              variant_id: 'v_phys_snapshot',
              requires_shipping: true,
              variant: {
                metadata: { pimVariantId: 'pv_phys_snapshot' },
                product: {
                  metadata: {
                    pimMasterId: 'm1',
                    pimVersionId: 'ver1',
                    fulfillmentKind: 'digital',
                    requiresShipping: false,
                  },
                },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const item = result.orders[0].createPayload.items[0];

    expect(item).toMatchObject({ fulfillmentKind: 'physical', requiresShipping: true });
  });

  // 무통장입금 선생성 주문은 입금 확인(capture) 전까지 WMS 출고 수집에서 제외
  const bankTransferOrder = (overrides: Record<string, unknown>) => ({
    id: 'order_bt_1',
    customer_id: 'cus_1',
    currency_code: 'KRW',
    total: 10000,
    subtotal: 10000,
    shipping_total: 0,
    discount_total: 0,
    created_at: '2026-06-23T01:00:00.000Z',
    updated_at: '2026-06-23T01:05:00.000Z',
    items: [
      {
        id: 'item_1',
        title: 'Product',
        quantity: 1,
        unit_price: 10000,
        variant_id: 'variant_1',
        variant: {
          metadata: { pimVariantId: 'pim_variant_1' },
          product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
        },
      },
    ],
    shipping_address: {
      first_name: 'Jane',
      last_name: 'Kim',
      phone: '010-0000-0000',
      postal_code: '12345',
      address_1: 'Seoul',
      address_2: '',
    },
    ...overrides,
  });

  it('무통장 입금대기(awaiting_deposit + authorized) 주문은 수집(OrderCreated)에서 제외한다', async () => {
    const provider = makeProvider({
      listOrders: jest
        .fn()
        .mockResolvedValue([
          bankTransferOrder({ payment_status: 'authorized', metadata: { bank_transfer_status: 'awaiting_deposit' } }),
        ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toHaveLength(0);
  });

  it('환불 신청(refund_status=requested) 주문은 승인 전이라 수집(OrderCreated)에서 제외한다', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        // 입금까지 완료(captured)됐어도 고객이 환불을 신청한 상태면 출고하면 안 됨
        bankTransferOrder({ payment_status: 'captured', metadata: { refund_status: 'requested' } }),
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toHaveLength(0);
  });

  it('입금 확인 후(captured)에는 awaiting_deposit metadata 가 남아있어도 수집한다', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        // confirmed metadata 갱신이 실패해 awaiting_deposit 가 남았더라도, captured 면 수집
        bankTransferOrder({ payment_status: 'captured', metadata: { bank_transfer_status: 'awaiting_deposit' } }),
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(1);
    expect(result.orders[0].externalOrderId).toBe('order_bt_1');
  });

  it('builds an OrderCreated payload that passes stream validation when optional address details are blank', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_blank_address_1',
          payment_status: 'authorized',
          customer_id: 'cus_1',
          currency_code: 'KRW',
          total: 12000,
          subtotal: 10000,
          shipping_total: 2000,
          discount_total: 0,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:05:00.000Z',
          items: [
            {
              id: 'item_1',
              title: 'Product',
              quantity: 2,
              unit_price: 5000,
              variant_id: 'variant_1',
              variant: {
                metadata: { pimVariantId: '11111111-1111-4111-8111-111111111111' },
                product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
              },
            },
          ],
          shipping_address: {
            first_name: 'Jane',
            last_name: 'Kim',
            phone: '010-0000-0000',
            postal_code: '12345',
            address_1: 'Seoul',
            address_2: '',
          },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);
    const payload = result.orders[0].createPayload;
    const schema = ORDER_STREAM.events.OrderCreated.schema;

    expect(schema?.safeParse(payload).success).toBe(true);
  });

  it('quarantines a mixed valid/invalid Medusa order when any line item lacks pimVariantId', async () => {
    const rawOrder = {
      id: 'order_mixed_1',
      payment_status: 'authorized',
      customer_id: 'cus_1',
      currency_code: 'KRW',
      total: 17000,
      subtotal: 15000,
      shipping_total: 2000,
      discount_total: 0,
      created_at: '2026-05-26T01:00:00.000Z',
      updated_at: '2026-05-26T01:05:00.000Z',
      items: [
        {
          id: 'item_valid',
          title: 'Valid Product',
          quantity: 1,
          unit_price: 5000,
          variant_id: 'variant_valid',
          variant: {
            metadata: { pimVariantId: 'pim_variant_1' },
            product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
          },
        },
        {
          id: 'item_missing',
          title: 'Unidentified Product',
          quantity: 1,
          unit_price: 10000,
          variant_id: 'variant_missing',
          variant: {
            metadata: {},
            product: { metadata: {} },
          },
        },
      ],
      shipping_address: {
        first_name: 'Jane',
        last_name: 'Kim',
        phone: '010-0000-0000',
        postal_code: '12345',
        address_1: 'Seoul',
        address_2: '101',
      },
    };
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([rawOrder]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      externalOrderId: 'order_mixed_1',
      sourceUpdatedAt: '2026-05-26T01:05:00.000Z',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      affectedLineIds: ['item_missing'],
      rawOrder,
    });
  });

  it('quarantines a Medusa order when line item PIM master or version metadata is missing', async () => {
    const rawOrder = {
      id: 'order_missing_product_identity_1',
      payment_status: 'authorized',
      customer_id: 'cus_1',
      currency_code: 'KRW',
      total: 12000,
      subtotal: 10000,
      shipping_total: 2000,
      discount_total: 0,
      created_at: '2026-05-26T01:00:00.000Z',
      updated_at: '2026-05-26T01:05:00.000Z',
      items: [
        {
          id: 'item_missing_master',
          title: 'Missing Master Product',
          quantity: 1,
          unit_price: 5000,
          variant_id: 'variant_missing_master',
          variant: {
            metadata: { pimVariantId: 'pim_variant_1' },
            product: { metadata: { pimVersionId: 'version_1' } },
          },
        },
        {
          id: 'item_missing_version',
          title: 'Missing Version Product',
          quantity: 1,
          unit_price: 5000,
          variant_id: 'variant_missing_version',
          variant: {
            metadata: { pimVariantId: 'pim_variant_2' },
            product: { metadata: { pimMasterId: 'master_2' } },
          },
        },
      ],
      shipping_address: {
        first_name: 'Jane',
        last_name: 'Kim',
        phone: '010-0000-0000',
        postal_code: '12345',
        address_1: 'Seoul',
        address_2: '101',
      },
    };
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([rawOrder]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      externalOrderId: 'order_missing_product_identity_1',
      sourceUpdatedAt: '2026-05-26T01:05:00.000Z',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      affectedLineIds: ['item_missing_master', 'item_missing_version'],
      rawOrder,
    });
  });

  it('extracts cancellation and refund lifecycle events without requiring an order candidate', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_lifecycle_1',
          status: 'canceled',
          payment_status: 'refunded',
          currency_code: 'KRW',
          total: 12000,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:20:00.000Z',
          canceled_at: '2026-05-26T01:15:00.000Z',
          transactions: [
            {
              id: 'txn_refund_1',
              reference: 'refund',
              reference_id: 'ref_1',
              amount: -12000,
              currency_code: 'KRW',
              created_at: '2026-05-26T01:18:00.000Z',
            },
          ],
          items: [],
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      externalOrderId: 'order_lifecycle_1',
      eligibleForOrderCreation: false,
      changes: {
        items: [],
        totalAmount: 12000,
      },
    });
    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toEqual([
      expect.objectContaining({
        externalOrderId: 'order_lifecycle_1',
        eventType: 'OrderCancelled',
        eventKey: 'cancelled',
        payload: expect.objectContaining({
          cancelledAt: '2026-05-26T01:15:00.000Z',
          refundRequired: false,
        }),
      }),
      expect.objectContaining({
        externalOrderId: 'order_lifecycle_1',
        eventType: 'OrderRefundCreated',
        eventKey: 'refund:ref_1',
        payload: expect.objectContaining({
          refundId: 'ref_1',
          amount: 12000,
          createdAt: '2026-05-26T01:18:00.000Z',
        }),
      }),
    ]);
    expect((result.lifecycleEvents ?? [])[0].payload).not.toHaveProperty('refundAmount');
    expect((result.lifecycleEvents ?? [])[0].rawEvent).not.toHaveProperty('refundedAmount');
  });

  it('marks a canceled order ineligible for creation even when payment is still captured', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_canceled_captured',
          status: 'canceled',
          payment_status: 'captured',
          currency_code: 'KRW',
          total: 12000,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:20:00.000Z',
          canceled_at: '2026-05-26T01:15:00.000Z',
          items: [
            {
              id: 'item_1',
              variant: { metadata: { pimVariantId: 'pim_variant_1' } },
            },
          ],
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    // A canceled snapshot whose payment is still captured must NOT seed a new Core order; it is
    // observed only for the cancellation lifecycle handoff.
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      externalOrderId: 'order_canceled_captured',
      eligibleForOrderCreation: false,
    });
    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toEqual([
      expect.objectContaining({
        externalOrderId: 'order_canceled_captured',
        eventType: 'OrderCancelled',
        eventKey: 'cancelled',
        payload: expect.objectContaining({ cancelledAt: '2026-05-26T01:15:00.000Z' }),
      }),
    ]);
  });

  it('keeps cancellation observations stable when refund rows appear later', async () => {
    const withoutRefund = {
      id: 'order_cancelled_1',
      status: 'canceled',
      payment_status: 'canceled',
      currency_code: 'KRW',
      total: 12000,
      created_at: '2026-05-26T01:00:00.000Z',
      updated_at: '2026-05-26T01:20:00.000Z',
      canceled_at: '2026-05-26T01:15:00.000Z',
      transactions: [],
      items: [],
    };
    const withRefund = {
      ...withoutRefund,
      payment_status: 'refunded',
      transactions: [
        {
          id: 'txn_refund_1',
          reference: 'refund',
          reference_id: 'ref_1',
          amount: -12000,
          currency_code: 'KRW',
          created_at: '2026-05-26T01:18:00.000Z',
        },
      ],
    };
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValueOnce([withoutRefund]).mockResolvedValueOnce([withRefund]),
    } as any);

    const first = await provider.fetchOrders(null);
    const second = await provider.fetchOrders(null);
    const firstCancellation = (first.lifecycleEvents ?? []).find((event) => event.eventType === 'OrderCancelled');
    const secondCancellation = (second.lifecycleEvents ?? []).find((event) => event.eventType === 'OrderCancelled');

    expect(second.lifecycleEvents ?? []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'OrderRefundCreated',
          eventKey: 'refund:ref_1',
        }),
      ]),
    );
    expect(secondCancellation).toBeDefined();
    expect(firstCancellation).toMatchObject({
      eventKey: secondCancellation?.eventKey,
      payload: secondCancellation?.payload,
      rawEvent: secondCancellation?.rawEvent,
    });
  });

  it('keeps refunded snapshots as ineligible order candidates without synthesizing refund events', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_refunded_without_rows',
          payment_status: 'refunded',
          currency_code: 'KRW',
          total: 12000,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:20:00.000Z',
          summary: { refunded_total: 0 },
          payment_collections: [{ payments: [{ id: 'pay_1', refunds: [] }] }],
          transactions: [],
          items: [],
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      externalOrderId: 'order_refunded_without_rows',
      sourceUpdatedAt: '2026-05-26T01:20:00.000Z',
      eligibleForOrderCreation: false,
      changes: {
        items: [],
        totalAmount: 12000,
      },
    });
    expect(result.failures).toHaveLength(0);
    expect(result.lifecycleEvents ?? []).toHaveLength(0);
  });

  // 주문 확인 메일의 수신자는 이 필드 하나에만 의존한다. notification 서비스에는
  // customerId → email 조회 경로가 없어서, 여기서 빠지면 메일이 조용히 전부 실패한다.
  it('carries the Medusa order email into the OrderCreated payload', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_email_1',
          payment_status: 'authorized',
          email: 'buyer@example.com',
          currency_code: 'KRW',
          total: 1000,
          subtotal: 1000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:05:00.000Z',
          items: [
            {
              id: 'item_1',
              title: 'Product',
              quantity: 1,
              unit_price: 1000,
              variant_id: 'variant_1',
              variant: {
                metadata: { pimVariantId: 'pim_variant_1' },
                product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
              },
            },
          ],
          shipping_address: { first_name: 'Jane', last_name: 'Kim' },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders[0].createPayload.email).toBe('buyer@example.com');
    // 계약(zod)도 통과해야 컨슈머까지 살아서 도착한다.
    expect(ORDER_STREAM.events.OrderCreated.schema!.parse(result.orders[0].createPayload)).toMatchObject({
      email: 'buyer@example.com',
    });
  });

  it('carries the Medusa display_id as displayOrderNo (알림에 #2332 로 표기)', async () => {
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          id: 'order_display_1',
          display_id: 2332,
          payment_status: 'authorized',
          currency_code: 'KRW',
          total: 1000,
          subtotal: 1000,
          shipping_total: 0,
          discount_total: 0,
          created_at: '2026-05-26T01:00:00.000Z',
          updated_at: '2026-05-26T01:05:00.000Z',
          items: [
            {
              id: 'item_1',
              title: 'Product',
              quantity: 1,
              unit_price: 1000,
              variant_id: 'variant_1',
              variant: {
                metadata: { pimVariantId: 'pim_variant_1' },
                product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
              },
            },
          ],
          shipping_address: { first_name: 'Jane', last_name: 'Kim' },
        },
      ]),
    } as any);

    const result = await provider.fetchOrders(null);

    expect(ORDER_STREAM.events.OrderCreated.schema!.parse(result.orders[0].createPayload)).toMatchObject({
      displayOrderNo: '2332',
    });
  });

  it('취소된 주문은 modification 에만 orderCancelled 를 싣는다 — 해시 입력(changes)은 그대로 (#1016 36번 PR 6 판정 3)', async () => {
    const base = {
      currency_code: 'KRW',
      total: 12000,
      created_at: '2026-05-26T01:00:00.000Z',
      updated_at: '2026-05-26T01:20:00.000Z',
      items: [],
    };
    const provider = makeProvider({
      listOrders: jest.fn().mockResolvedValue([
        {
          ...base,
          id: 'order_c',
          status: 'canceled',
          payment_status: 'refunded',
          canceled_at: '2026-05-26T01:15:00.000Z',
        },
        { ...base, id: 'order_l', status: 'pending', payment_status: 'captured' },
      ]),
    } as any);

    const { orders } = await provider.fetchOrders(null);
    const byId = new Map(orders.map((o) => [o.externalOrderId, o]));
    const cancelled = byId.get('order_c');
    const live = byId.get('order_l');
    if (!cancelled || !live) throw new Error('unreachable');

    expect(cancelled.modification.orderCancelled).toBe(true);
    expect('orderCancelled' in cancelled.changes).toBe(false);
    expect('orderCancelled' in live.modification).toBe(false);
    // 계약 스키마가 칸을 안다 — 모르면 zod 가 조용히 지운다
    const parsed = ORDER_STREAM.events.OrderModified.schema!.parse({
      orderId: 'wms-1',
      salesChannel: 'medusa',
      externalOrderId: 'order_c',
      modifiedAt: cancelled.modifiedAt,
      snapshot: cancelled.modification,
    });
    expect(parsed.snapshot.orderCancelled).toBe(true);
  });

  describe('부분취소 진행 기록 (#1016 35번 PR-C)', () => {
    const order = (metadata: Record<string, unknown> | undefined) => ({
      id: 'order_pc_1',
      payment_status: 'captured',
      currency_code: 'KRW',
      total: 9000,
      subtotal: 9000,
      shipping_total: 0,
      discount_total: 0,
      created_at: '2026-10-07T00:00:00.000Z',
      updated_at: '2026-10-07T00:05:00.000Z',
      metadata,
      items: [
        {
          id: 'item_1',
          title: 'P',
          quantity: 1,
          unit_price: 9000,
          variant_id: 'variant_1',
          variant: {
            metadata: { pimVariantId: 'pim_variant_1' },
            product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
          },
        },
      ],
      shipping_address: { first_name: 'J', phone: '010', postal_code: '1', address_1: 'S', address_2: '1' },
    });
    const record = {
      requestHash: 'h',
      stage: 'edited',
      items: [{ item_id: 'item_1', quantity: 1 }],
      refundAmount: 27500,
      shippingCharge: 0,
      shippingRefund: 3000,
      shippingNotAdjusted: false,
      groupFees: {},
      at: '2026-10-07T00:04:00.000Z',
      orderVersion: 2,
    };

    it('metadata.partialCancels 를 requestId 순으로 modification·changes 에 싣는다', async () => {
      const provider = makeProvider({
        listOrders: jest
          .fn()
          .mockResolvedValue([
            order({ partialCancels: { 'req-b': { ...record, stage: 'refunded' }, 'req-a': record } }),
          ]),
      });
      const [item] = (await provider.fetchOrders(null)).orders;
      const expected = [
        {
          requestId: 'req-a',
          stage: 'edited',
          refundAmount: 27500,
          shippingCharge: 0,
          shippingRefund: 3000,
          shippingNotAdjusted: false,
        },
        {
          requestId: 'req-b',
          stage: 'refunded',
          refundAmount: 27500,
          shippingCharge: 0,
          shippingRefund: 3000,
          shippingNotAdjusted: false,
        },
      ];
      expect(item.modification.cancelRequests).toEqual(expected);
      expect(item.changes.cancelRequests).toEqual(expected);
    });

    it('상계액이 있으면 싣고, 0 이면 키가 없다(#1016 37번)', async () => {
      const provider = makeProvider({
        listOrders: jest.fn().mockResolvedValue([
          order({
            partialCancels: {
              'req-a': { ...record, externalRefundApplied: 10000 },
              'req-b': { ...record, externalRefundApplied: 0 },
            },
          }),
        ]),
      });
      const [item] = (await provider.fetchOrders(null)).orders;
      expect(item.changes.cancelRequests?.[0]).toMatchObject({ requestId: 'req-a', externalRefundApplied: 10000 });
      expect('externalRefundApplied' in (item.changes.cancelRequests?.[1] ?? {})).toBe(false);
    });

    it('기록이 없으면 changes 에 키 자체가 없다 — 모든 Medusa 주문의 해시가 바이트 단위로 그대로다', async () => {
      const provider = makeProvider({ listOrders: jest.fn().mockResolvedValue([order(undefined)]) });
      const [item] = (await provider.fetchOrders(null)).orders;
      expect(Object.keys(item.changes).sort()).toEqual(['items', 'shippingAddress', 'totalAmount']);
      expect('cancelRequests' in item.modification).toBe(false);
    });

    it('지운 기록(null)·모르는 단계·숫자 아닌 금액은 버린다', async () => {
      const provider = makeProvider({
        listOrders: jest.fn().mockResolvedValue([
          order({
            partialCancels: {
              'req-null': null,
              'req-weird': { ...record, stage: 'canceled' },
              'req-nan': { ...record, refundAmount: 'x' },
            },
          }),
        ]),
      });
      const [item] = (await provider.fetchOrders(null)).orders;
      expect('cancelRequests' in item.changes).toBe(false);
    });
  });
  describe('교환 대체 줄 (K8 PR11)', () => {
    const baseOrder = (extraItems: unknown[]) => ({
      id: 'order_ex_1',
      payment_status: 'captured',
      customer_id: 'cus_1',
      currency_code: 'KRW',
      total: 10000,
      subtotal: 10000,
      created_at: '2026-10-27T01:00:00.000Z',
      updated_at: '2026-10-27T01:05:00.000Z',
      items: [
        {
          id: 'item_1',
          title: 'Product',
          quantity: 1,
          unit_price: 10000,
          variant_id: 'variant_1',
          variant: {
            metadata: { pimVariantId: 'pim_variant_1' },
            product: { metadata: { pimMasterId: 'master_1', pimVersionId: 'version_1' } },
          },
        },
        ...extraItems,
      ],
      shipping_address: { first_name: 'Jane', phone: '010-0000-0000', postal_code: '12345', address_1: 'Seoul' },
    });
    const replacement = {
      id: 'item_x',
      title: 'Product',
      quantity: 1,
      unit_price: 0,
      metadata: { almondExchange: { requestId: 'cr_1', sourceItemId: 'item_1', variantId: 'variant_1' } },
    };

    it('대체 줄은 스냅샷 줄과 createPayload items 에서 빠진다', async () => {
      const before = await makeProvider({
        listOrders: jest.fn().mockResolvedValue([baseOrder([])]),
      } as any).fetchOrders(null);
      const after = await makeProvider({
        listOrders: jest
          .fn()
          .mockResolvedValue([{ ...baseOrder([{ ...replacement, unit_price: 7000 }]), total: 17000 }]),
      } as any).fetchOrders(null);
      expect(after.failures).toHaveLength(0);
      expect(after.orders[0].createPayload.items.map((i) => i.orderItemId)).toEqual(['item_1']);
      expect(after.orders[0].createPayload.items).toEqual(before.orders[0].createPayload.items);
      // 실제 교환은 값이 V > 0 인 줄을 더해 order.total 이 V 만큼 오른다 — changes 에서 달라지는 칸은 totalAmount 뿐이다
      // (core 변경 판정은 주소·줄만 비교하므로 no-op OrderModified 한 번으로 끝난다 — 수용된 동작).
      expect(after.orders[0].changes).toEqual({ ...before.orders[0].changes, totalAmount: 17000 });
    });
  });
});
