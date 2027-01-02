import { maskRecipientAddress, maskRecipientPhone } from './recipient-snapshot';

describe('maskRecipientAddress', () => {
  it.each([
    ['도로명 건물번호와 상세주소를 가린다', '서울 마포구 월드컵북로 396 10층', '서울 마포구 월드컵북로 ***'],
    ['부번이 있는 건물번호도 가린다', '서울특별시 강남구 테헤란로 123-4', '서울특별시 강남구 테헤란로 ***'],
    ['번길 도로명은 길 이름까지 남긴다', '경기 성남시 분당구 신흥로511번길 80', '경기 성남시 분당구 신흥로511번길 ***'],
    ['지번 주소는 읍면동까지 남긴다', '서울 마포구 상암동 1600', '서울 마포구 상암동 ***'],
    ['경계를 못 찾으면 숫자 앞까지만 남긴다', '월드컵북로 396번지 10층', '월드컵북로 ***'],
    [
      '번지 뒤 아파트 동을 읍면동으로 오인하지 않는다',
      '서울 마포구 월드컵북로 396번지 101동 1001호',
      '서울 마포구 ***',
    ],
    ['붙여 쓴 아파트 동도 남기지 않는다', '서울 마포구 가나아파트101동 1001호', '서울 마포구 ***'],
    ['쉼표가 붙은 영문 주소도 번호를 남기지 않는다', 'Teheran-ro 123, Gangnam-gu', 'Teheran-ro ***'],
  ])('%s', (_name, roadAddress, expected) => {
    expect(maskRecipientAddress({ roadAddress })).toBe(expected);
  });

  it.each([
    ['주소가 비었다', { roadAddress: '  ' }],
    ['번호로 시작하는 주소라 남길 앞부분이 없다', { roadAddress: '123, Teheran-ro, Seoul' }],
    ['주소가 없다', { recipientName: '홍길동' }],
    ['스냅샷이 없다', null],
  ])('%s면 null', (_name, snapshot) => {
    expect(maskRecipientAddress(snapshot)).toBeNull();
  });
});

describe('maskRecipientPhone', () => {
  it.each([
    ['하이픈 표기', '010-1234-5678', '010-****-5678'],
    ['숫자만 있는 표기', '01012345678', '010-****-5678'],
    ['국가번호 표기', '+821012345678', '010-****-5678'],
    ['서울 지역번호', '02-123-4567', '02-1**-4567'],
  ])('%s를 맞춘 뒤 가린다', (_name, phone, expected) => {
    expect(maskRecipientPhone({ phone })).toBe(expected);
  });

  it.each([
    ['연락처가 비었다', { phone: '' }],
    ['연락처가 없다', {}],
  ])('%s면 null', (_name, snapshot) => {
    expect(maskRecipientPhone(snapshot)).toBeNull();
  });
});
