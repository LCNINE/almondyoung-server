import { orderSwitchDecision } from './order-switch-policy';

describe('orderSwitchDecision', () => {
  it('접수·연락 글은 그대로 두고 저장 전 작업 입력만 이름을 적어 확인한다', () => {
    expect(
      orderSwitchDecision(
        {
          cancel: { dirty: true, pending: false },
          recipient: { dirty: true, pending: false },
          line_composition: { dirty: true, pending: false },
          send_extra: { dirty: true, pending: false },
        },
        { labels: ['보류 사유'], unsettled: false }
      )
    ).toEqual({
      kind: 'confirm',
      labels: [
        '취소 입력',
        '받는 분 변경 입력',
        '상품 바꾸기 입력',
        '더 보내기 입력',
        '보류 사유',
      ],
    });
  });

  it('결과를 모르는 작업 입력은 다른 주문으로 옮길 수 있다', () => {
    expect(
      orderSwitchDecision(
        {
          cancel: { dirty: false, pending: true },
          recipient: { dirty: false, pending: true },
        },
        { labels: [], unsettled: false }
      )
    ).toEqual({ kind: 'allow', labels: [] });
  });

  it('보류 전송 중이거나 결과를 모를 때만 전환을 막는다', () => {
    expect(
      orderSwitchDecision({}, { labels: ['보류 사유'], unsettled: true })
    ).toEqual({
      kind: 'block',
      labels: [],
    });
  });
});
