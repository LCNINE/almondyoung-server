import { matchPreparationFilter } from './preparation-filter';

const box = {
  bucket: 'ready' as const,
  orderedOn: '2026-11-10',
  channels: ['naver'],
};

describe('matchPreparationFilter', () => {
  it('shows every box when no condition is given', () => {
    expect(matchPreparationFilter({}, box)).toBe('shown');
  });

  it('hides a box ordered after the end date and counts one before the start date separately', () => {
    expect(matchPreparationFilter({ orderedFrom: '2026-11-10', orderedTo: '2026-11-10' }, box)).toBe('shown');
    expect(matchPreparationFilter({ orderedTo: '2026-11-09' }, box)).toBe('hidden');
    expect(matchPreparationFilter({ orderedFrom: '2026-11-11' }, box)).toBe('before_range');
  });

  it('keeps a box without an order date whatever the date range is', () => {
    expect(
      matchPreparationFilter({ orderedFrom: '2026-12-01', orderedTo: '2026-12-01' }, { ...box, orderedOn: null }),
    ).toBe('shown');
  });

  it('shows a box when any of its orders came from a chosen channel', () => {
    expect(matchPreparationFilter({ channels: ['coupang', 'naver'] }, { ...box, channels: ['medusa', 'naver'] })).toBe(
      'shown',
    );
    expect(matchPreparationFilter({ channels: ['coupang'] }, box)).toBe('hidden');
    expect(matchPreparationFilter({ channels: ['coupang'] }, { ...box, channels: [] })).toBe('hidden');
  });

  it('does not count an old box from another channel as waiting before the range', () => {
    expect(matchPreparationFilter({ orderedFrom: '2026-12-01', channels: ['coupang'] }, box)).toBe('hidden');
  });

  it.each(['mergeable', 'resume', 'needs_info', 'held'] as const)(
    'never hides a %s box, which needs attention whatever the conditions are',
    (bucket) => {
      expect(
        matchPreparationFilter(
          { orderedFrom: '2026-12-01', orderedTo: '2026-12-02', channels: ['coupang'] },
          { ...box, bucket },
        ),
      ).toBe('shown');
    },
  );
});
