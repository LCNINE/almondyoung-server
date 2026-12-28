/** @jest-environment jsdom */
import { photo } from '@packages/product-description/testing/fixtures';
import { parseMarkdown } from '@packages/product-description/testing/parse-markdown';
import {
  DESCRIPTION_MAX,
  fitDescription,
  loadPageDraft,
  pageDraftKey,
  savePageDraft,
  toAiDraftNotice,
  type PageDraft,
} from './page-draft';

const mockParse = (markdown: string) => parseMarkdown(markdown);

jest.mock(
  '@/features/mall/products-detail/components/description/parse-product-description',
  () => ({
    parseProductDescription: (markdown: string) => mockParse(markdown),
  })
);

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
      lostPhotos: 0,
    });
  });

  it('cuts text over the limit and says so', () => {
    const result = fitDescription('가'.repeat(DESCRIPTION_MAX + 1));

    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(DESCRIPTION_MAX);
  });

  it('cuts before a photo that would not fit and counts it and the ones after it', () => {
    const head = '가'.repeat(DESCRIPTION_MAX - 10);
    const text = `${photo(1)}\n\n${head.slice(photo(1).length + 4)}\n\n${photo(2)}\n\n글\n\n${photo(3)}`;

    expect(fitDescription(text)).toEqual({
      text: text.slice(0, text.indexOf(photo(2))).trimEnd(),
      truncated: true,
      lostPhotos: 2,
    });
  });

  it('keeps a photo that ends right at the limit', () => {
    const head = '가'.repeat(DESCRIPTION_MAX - photo(1).length - 2);
    const text = `${head}\n\n${photo(1)}`;

    expect(fitDescription(`${text}\n\n끝`)).toEqual({
      text,
      truncated: true,
      lostPhotos: 0,
    });
  });
});

describe('toAiDraftNotice', () => {
  const cut = '가'.repeat(DESCRIPTION_MAX + 1);

  it.each([
    ['짧은 소개', [], null],
    ['짧은 소개', ['a'], '사진 1장은 넣지 못했어요. 직접 넣어 주세요.'],
    [cut, [], 'AI 초안이 5000자를 넘어 뒷부분을 잘랐어요. 확인해 주세요.'],
    [
      `${cut}\n\n${photo(1)}`,
      ['a'],
      'AI 초안이 5000자를 넘어 뒷부분을 잘랐어요. 확인해 주세요. 사진 2장은 넣지 못했어요. 직접 넣어 주세요.',
    ],
  ])('says what the draft lost (%#)', (text, unplaced, notice) => {
    expect(toAiDraftNotice(fitDescription(text), unplaced)).toBe(notice);
  });
});
