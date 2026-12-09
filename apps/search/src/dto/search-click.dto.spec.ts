import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SearchClickDto } from './search-click.dto';

const ok = { searchId: 'a'.repeat(32), productId: 'pm_123', position: 1, section: 'pinned', kind: 'cart' };
const errors = (body: Record<string, unknown>) => validateSync(plainToInstance(SearchClickDto, body));

describe('SearchClickDto', () => {
  it('맞는 본문은 통과한다', () => expect(errors(ok)).toHaveLength(0));

  it.each([
    { searchId: 'A'.repeat(32) },
    { searchId: 'a'.repeat(31) },
    { searchId: undefined },
    { productId: '' },
    { productId: 'x'.repeat(65) },
    { productId: 12 },
    { position: 0 },
    { position: 10001 },
    { position: 1.5 },
    { position: '3' },
    { section: 'similar' },
    { kind: 'view' },
  ])('틀린 값은 막는다: %p', (patch) => {
    expect(errors({ ...ok, ...patch }).length).toBeGreaterThan(0);
  });
});
