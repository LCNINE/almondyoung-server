import { shipHoldUntilText } from './ship-hold-dialog';

it('날짜 보류의 끝을 한국 시각 0시부터 다시 출고 준비에 표시된다고 안내한다', () => {
  expect(shipHoldUntilText('2026-12-02T15:00:00.000Z')).toBe(
    '2026-12-03 0시부터 다시 출고 준비에 표시됩니다'
  );
});

it('무기한 보류는 날짜가 있는 것처럼 말하지 않는다', () => {
  expect(shipHoldUntilText('9999-12-30T15:00:00.000Z')).toBe('무기한');
});
