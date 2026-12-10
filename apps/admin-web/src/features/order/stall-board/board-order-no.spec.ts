import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { boardOrderNo } from './board-order-no';

describe('boardOrderNo', () => {
  it('자사몰 주문은 주문내역과 같이 날짜-번호로 보인다', () => {
    const orderedAt = '2026-09-10T01:00:00.000Z';

    expect(
      boardOrderNo({
        displayOrderNo: '3900',
        channelOrderId: 'order_01J8',
        orderedAt,
      })
    ).toBe(formatCustomerOrderNo('3900', orderedAt, 'order_01J8'));
    expect(
      boardOrderNo({
        displayOrderNo: '3900',
        channelOrderId: 'order_01J8',
        orderedAt,
      })
    ).toBe('20260910-3900');
  });

  it('한국 날짜 기준으로 넘어간다', () => {
    expect(
      boardOrderNo({
        displayOrderNo: '3900',
        channelOrderId: 'order_01J8',
        orderedAt: '2026-09-09T15:30:00.000Z',
      })
    ).toBe('20260910-3900');
  });

  it('외부채널은 채널 주문번호를 그대로 쓴다', () => {
    expect(
      boardOrderNo({
        displayOrderNo: null,
        channelOrderId: '2026091012345',
        orderedAt: '2026-09-10T01:00:00.000Z',
      })
    ).toBe(
      formatCustomerOrderNo(null, '2026-09-10T01:00:00.000Z', '2026091012345')
    );
  });

  it('판매처 주문은 판매처 주문번호만 보인다', () => {
    const channelOrderId = '0f8fad5b-d9cb-469f-a165-70867728950e:B2B-1';

    expect(
      boardOrderNo({
        displayOrderNo: 'B2B-1',
        channelOrderId,
        orderedAt: '2026-12-01T01:00:00.000Z',
      })
    ).toBe('B2B-1');
  });
});

describe('boardOrderNo 표시 번호가 채널 주문번호와 같을 때', () => {
  it('주문내역과 같은 글자로 보인다', () => {
    const input = {
      displayOrderNo: '2026091012345',
      channelOrderId: '2026091012345',
      orderedAt: '2026-09-10T01:00:00.000Z',
    };

    expect(boardOrderNo(input)).toBe(
      formatCustomerOrderNo(
        input.displayOrderNo,
        input.orderedAt,
        input.channelOrderId
      )
    );
    expect(boardOrderNo(input)).toBe('20260910-2026091012345');
  });
});

describe('boardOrderNo 표시 번호 필드가 없는 옛 응답', () => {
  it('orderNo 로 표시 번호를 되짚는다', () => {
    expect(
      boardOrderNo({
        orderNo: '3900',
        channelOrderId: 'order_01J8',
        orderedAt: '2026-09-10T01:00:00.000Z',
      })
    ).toBe('20260910-3900');
  });

  it('orderNo 가 채널 주문번호와 같으면 표시 번호가 없는 것으로 본다', () => {
    expect(
      boardOrderNo({
        orderNo: '2026091012345',
        channelOrderId: '2026091012345',
        orderedAt: '2026-09-10T01:00:00.000Z',
      })
    ).toBe('2026091012345');
  });

  it('core 가 표시 번호 없음(null)이라 하면 추측하지 않는다', () => {
    expect(
      boardOrderNo({
        orderNo: '3900',
        displayOrderNo: null,
        channelOrderId: 'order_01J8',
        orderedAt: '2026-09-10T01:00:00.000Z',
      })
    ).toBe('order_01J8');
  });
});

describe('boardOrderNo 표시 번호 없는 주문', () => {
  it('내부 id 대신 번호없음 뒤 여섯 자리로 보인다', () => {
    expect(
      boardOrderNo({
        orderNo: 'order_01KSZVNK1820CGQC81787W658V',
        displayOrderNo: null,
        channelOrderId: 'order_01KSZVNK1820CGQC81787W658V',
        orderedAt: '2026-06-01T00:00:00.000Z',
      })
    ).toBe('번호없음-7W658V');
  });
});
