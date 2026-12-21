import { SIDE_READY, backPreviewUrl, readSideSignal } from './side-preview';

const SHOP = 'https://shop.example';
const frame = {};
const ready = { origin: SHOP, data: { type: SIDE_READY }, source: frame };

describe('뒷면 미리보기 프레임', () => {
  it('스토어프론트 주소로 프레임 주소를 만들고, 주소가 없으면 만들지 않는다', () => {
    expect(backPreviewUrl(`${SHOP}/`, 'kr')).toBe(
      `${SHOP}/kr/almond-template-back`
    );
    expect(backPreviewUrl('', 'kr')).toBeNull();
  });

  it('우리 프레임이 스토어프론트 출처로 보낸 신호만 읽는다', () => {
    expect(readSideSignal(ready, SHOP, frame)).toBe(SIDE_READY);
    expect(readSideSignal(ready, 'https://other.example', frame)).toBeNull();
    expect(readSideSignal(ready, SHOP, {})).toBeNull();
    expect(readSideSignal(ready, SHOP, null)).toBeNull();
    expect(
      readSideSignal({ ...ready, data: { type: 'other' } }, SHOP, frame)
    ).toBeNull();
  });
});
