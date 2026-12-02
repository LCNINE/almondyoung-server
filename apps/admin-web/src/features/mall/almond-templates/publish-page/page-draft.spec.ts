/** @jest-environment jsdom */
import {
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
});
