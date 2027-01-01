import { ORDER_REJECTION_REASONS } from '@packages/event-contracts/streams';
import { orderRejectionText as screenText } from '../../../../wallet-web/lib/order-rejection';
import { orderRejectionText } from './order-rejection-text';

describe('주문 거절 안내 문장', () => {
  it.each([...ORDER_REJECTION_REASONS])('%s 는 메일과 결제 화면이 같은 이유를 말한다', (reason) => {
    expect(orderRejectionText(reason)).toBe(screenText({ orderRejection: reason }));
  });
});
