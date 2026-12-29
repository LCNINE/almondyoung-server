import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateSeasonThemeDto } from './create-season-theme.dto';
import { UpdateSeasonThemeDto } from './update-season-theme.dto';

const valid = {
  kind: 'snow',
  intensity: 'low',
  displayStartAt: '2026-12-29T00:00:00.000Z',
  displayEndAt: '2027-02-28T23:59:00+09:00',
};

const createErrors = (body: object) =>
  validateSync(plainToInstance(CreateSeasonThemeDto, body)).map((error) => error.property);

describe('시즌 테마 입력 검증', () => {
  it('시간대가 있는 실재하는 일시만 받는다', () => {
    expect(createErrors(valid)).toEqual([]);
    expect(createErrors({ ...valid, displayStartAt: '2026-02-30T00:00:00Z' })).toEqual(['displayStartAt']);
    expect(createErrors({ ...valid, displayStartAt: '2026-12-29T09:00:00' })).toEqual(['displayStartAt']);
    expect(createErrors({ ...valid, displayStartAt: '2026-12-29' })).toEqual(['displayStartAt']);
  });

  it('isActive 는 생략할 수 있지만 null 은 거절한다', () => {
    expect(createErrors({ ...valid, isActive: null })).toEqual(['isActive']);
  });

  it('수정도 같은 일시 규칙을 쓴다', () => {
    const errors = validateSync(plainToInstance(UpdateSeasonThemeDto, { displayEndAt: '2026-12-29T09:00:00' }));

    expect(errors.map((error) => error.property)).toEqual(['displayEndAt']);
  });
});
