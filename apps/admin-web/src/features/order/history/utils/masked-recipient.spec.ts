import { maskPiiValue } from '../../../../../../../libs/shared/src/pii/mask';
import { isMaskedRecipient } from './masked-recipient';

const raw = {
  recipientName: '홍길동',
  phone: '010-1234-5678',
  postalCode: '06236',
  roadAddress: '서울 강남구 테헤란로 1',
  detailAddress: '1층',
  deliveryNote: '문 앞 *꼭*',
  entrancePassword: '',
};

describe('isMaskedRecipient', () => {
  it('원문은 막지 않는다', () => {
    expect(isMaskedRecipient(raw)).toBe(false);
  });

  it.each([
    ['recipientName', 'name'],
    ['phone', 'phone'],
    ['postalCode', 'postal'],
    ['roadAddress', 'address'],
    ['detailAddress', 'text'],
    ['deliveryNote', 'text'],
  ] as const)('%s 하나만 가려져도 막는다', (key, kind) => {
    expect(
      isMaskedRecipient({ ...raw, [key]: maskPiiValue(kind, raw[key]) })
    ).toBe(true);
  });
});
