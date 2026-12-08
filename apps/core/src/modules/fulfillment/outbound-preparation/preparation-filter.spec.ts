import {
  emptyPreparationTally,
  matchPreparationFilter,
  PreparationBoxFacts,
  PreparationFilter,
  tallyPreparationBox,
} from './preparation-filter';

const box: PreparationBoxFacts = {
  bucket: 'ready',
  orderedOn: '2026-11-10',
  channels: ['naver'],
  kind: 'general',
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

  it('shows only the boxes of the chosen tab', () => {
    expect(matchPreparationFilter({ kind: 'general' }, box)).toBe('shown');
    expect(matchPreparationFilter({ kind: 'apart' }, box)).toBe('hidden');
    expect(matchPreparationFilter({ kind: 'apart' }, { ...box, kind: 'apart' })).toBe('shown');
    expect(matchPreparationFilter({ kind: 'apart' }, { ...box, bucket: 'needs_info' })).toBe('shown');
  });
});

describe('tallyPreparationBox', () => {
  const tallyOf = (filter: PreparationFilter, boxes: PreparationBoxFacts[]) => {
    const tally = emptyPreparationTally();

    for (const entry of boxes) {
      tallyPreparationBox(tally, filter, entry, matchPreparationFilter(filter, entry));
    }

    return tally;
  };

  it('counts each tab whichever tab is open, under the other conditions', () => {
    const tally = tallyOf({ kind: 'general', orderedFrom: '2026-11-01' }, [
      box,
      { ...box, kind: 'apart' },
      { ...box, kind: 'apart', bucket: 'partial' },
      { ...box, kind: 'apart', orderedOn: '2026-10-01' },
      { ...box, kind: 'apart', bucket: 'held' },
    ]);

    expect(tally.kinds).toEqual({ general: 1, apart: 2 });
    expect(tally.beforeRange).toBe(0);
  });

  it('counts each channel whichever channel is chosen, once per channel of a consolidated box', () => {
    const tally = tallyOf({ channels: ['coupang'] }, [
      box,
      { ...box, bucket: 'unavailable', channels: ['naver', 'coupang', 'naver'] },
      { ...box, kind: 'apart' },
    ]);

    expect(Object.fromEntries(tally.channels)).toEqual({
      naver: { ready: 2, partial: 0, unavailable: 1 },
      coupang: { ready: 0, partial: 0, unavailable: 1 },
    });
  });

  it('counts the shown boxes by order date and the old ones apart', () => {
    const tally = tallyOf({ kind: 'general', orderedFrom: '2026-11-10' }, [
      box,
      { ...box, bucket: 'partial' },
      { ...box, orderedOn: '2026-11-12' },
      { ...box, orderedOn: '2026-11-01' },
      { ...box, orderedOn: null },
      { ...box, kind: 'apart', orderedOn: '2026-11-12' },
      { ...box, bucket: 'resume', orderedOn: '2026-11-12' },
    ]);

    expect(Object.fromEntries(tally.dates)).toEqual({ '2026-11-10': 2, '2026-11-12': 1 });
    expect(tally.beforeRange).toBe(1);
  });
});
