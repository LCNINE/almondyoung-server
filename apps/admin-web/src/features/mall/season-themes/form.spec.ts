import type { SeasonThemeDto } from '@/lib/types/dto/products';
import {
  describePeriod,
  EMPTY_SEASON_THEME_FORM,
  parseSeasonThemeForm,
  seasonThemeDisplayState,
  seasonThemeFormFromDto,
} from './form';

const theme: SeasonThemeDto = {
  id: 'theme-1',
  kind: 'snow',
  intensity: 'medium',
  displayStartAt: '2026-12-29T00:00:00.000Z',
  displayEndAt: '2027-02-28T23:59:00.000Z',
  isActive: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('parseSeasonThemeForm', () => {
  it('기간이 비거나 뒤집히면 고칠 점을 알려 준다', () => {
    expect(parseSeasonThemeForm(EMPTY_SEASON_THEME_FORM).error).toBeDefined();
    expect(
      parseSeasonThemeForm({
        intensity: 'low',
        displayStartAt: '2027-01-02T00:00',
        displayEndAt: '2027-01-01T00:00',
      }).error
    ).toBeDefined();
  });

  it('일시를 바꾸지 않으면 원래 값의 초를 지키고, 바꾸면 새 값을 쓴다', () => {
    const original = { ...theme, displayEndAt: '2027-02-28T23:59:59.000Z' };
    const form = seasonThemeFormFromDto(original);

    expect(parseSeasonThemeForm(form, original).dto?.displayEndAt).toBe(
      original.displayEndAt
    );
    expect(
      parseSeasonThemeForm(
        { ...form, displayEndAt: '2027-03-05T00:00' },
        original
      ).dto?.displayEndAt
    ).toBe(new Date('2027-03-05T00:00').toISOString());
  });

  it('응답을 폼에 넣었다가 그대로 저장하면 값이 바뀌지 않는다', () => {
    expect(parseSeasonThemeForm(seasonThemeFormFromDto(theme)).dto).toEqual({
      kind: 'snow',
      intensity: 'medium',
      displayStartAt: theme.displayStartAt,
      displayEndAt: theme.displayEndAt,
    });
  });
});

it('기간을 날짜와 일수로 설명한다', () => {
  expect(
    describePeriod({
      intensity: 'low',
      displayStartAt: '2026-12-29T00:00',
      displayEndAt: '2027-02-28T23:59',
    })
  ).toBe('12월 29일부터 2월 28일까지 62일 동안 보입니다.');
  expect(describePeriod(EMPTY_SEASON_THEME_FORM)).toBeNull();
});

it('기간 전·중·후와 미사용을 구별한다', () => {
  const at = (iso: string) => new Date(iso).getTime();

  expect(
    seasonThemeDisplayState(theme, at('2026-12-01T00:00:00.000Z')).label
  ).toBe('예약됨');
  expect(
    seasonThemeDisplayState(theme, at('2027-01-01T00:00:00.000Z')).label
  ).toBe('노출 중');
  expect(seasonThemeDisplayState(theme, at(theme.displayEndAt)).label).toBe(
    '종료됨'
  );
  expect(seasonThemeDisplayState({ ...theme, isActive: false }).label).toBe(
    '미사용'
  );
});
