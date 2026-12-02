/** @jest-environment jsdom */
import {
  DESCRIPTION_MAX,
  fitDescription,
  loadPageDraft,
  pageDraftKey,
  savePageDraft,
  type PageDraft,
} from './page-draft';

const draft: PageDraft = {
  version: 2,
  step: 3,
  name: '명함',
  shippingGroupCode: 'print-card',
  picked: { papers: [1], colors: [2], qtys: [500] },
  priceMethod: 'table',
  discountPct: 0,
  edited: { a: 12900 },
  off: [],
  description: '',
};

describe('page draft', () => {
  beforeEach(() => window.localStorage.clear());

  it('restores what it saved', () => {
    savePageDraft('t1', draft);

    expect(loadPageDraft('t1')).toEqual(draft);
  });

  it('ignores a draft of another shape', () => {
    window.localStorage.setItem(
      pageDraftKey('t1'),
      JSON.stringify({ ...draft, version: undefined, times: 2.5 })
    );

    expect(loadPageDraft('t1')).toBeNull();
  });

  it('drops an edited price core would refuse', () => {
    savePageDraft('t1', { ...draft, edited: { a: 12900, b: 0.5 } });

    expect(loadPageDraft('t1')?.edited).toEqual({ a: 12900 });
  });

  it('keeps the design stamps for the publish and link-retry gates', () => {
    const stamped: PageDraft = {
      ...draft,
      checkedUpdatedAt: '2026-12-02T01:00:00Z',
      pendingMasterId: 'm1',
      pendingTemplateUpdatedAt: '2026-12-02T01:00:00Z',
    };
    savePageDraft('t1', stamped);

    expect(loadPageDraft('t1')).toEqual(stamped);
  });

  it('cuts a description longer than the limit', () => {
    savePageDraft('t1', {
      ...draft,
      description: 'a'.repeat(DESCRIPTION_MAX + 10),
    });

    expect(loadPageDraft('t1')?.description).toHaveLength(DESCRIPTION_MAX);
  });
});

describe('fitDescription', () => {
  it('keeps text within the limit as is', () => {
    expect(fitDescription('짧은 소개')).toEqual({
      text: '짧은 소개',
      truncated: false,
    });
  });

  it('cuts text over the limit and says so', () => {
    const result = fitDescription('가'.repeat(DESCRIPTION_MAX + 1));

    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(DESCRIPTION_MAX);
  });
});
