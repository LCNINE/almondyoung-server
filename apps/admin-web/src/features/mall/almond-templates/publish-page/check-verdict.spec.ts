import type { PrintOptionsDto } from '@/lib/types/dto/print-catalog';
import type { AdminAlmondTemplateDetailDto } from '@/lib/types/dto/products';
import {
  DESIGN_CHANGED,
  TEMPLATE_UNREAD,
  WOWPRESS_UNCHECKED,
  checkVerdict,
  freshCheckGate,
  isUnsupportedSizeError,
  readFreshGate,
  type OptionsState,
  type QuoteState,
} from './check-verdict';

const options = (over: Partial<PrintOptionsDto> = {}): OptionsState => ({
  status: 'ready',
  options: {
    prodno: 40073,
    prodname: '일반명함',
    cutsizeHalfMm: 1,
    papers: [],
    colors: [],
    quantities: [],
    requiredAwk: [],
    forbiddenAwk: [],
    bleedMatches: true,
    accessoryAxes: [],
    ...over,
  },
});
const quoted: QuoteState = {
  status: 'ok',
  comboLabel: '무코팅 · 단면 · 500매',
  price: 4510,
};
const clean = { issues: [], warnings: [], checkedAt: '2026-12-02T00:00:00Z' };

describe('checkVerdict', () => {
  it('passes a clean template that wowpress can make', () => {
    const verdict = checkVerdict({
      printKind: true,
      printCheck: clean,
      options: options(),
      quote: quoted,
    });

    expect(verdict.kind).toBe('passed');
  });

  it('keeps warnings without blocking', () => {
    const verdict = checkVerdict({
      printKind: true,
      printCheck: { ...clean, warnings: ['앞면의 사진: 해상도 120dpi'] },
      options: options(),
      quote: quoted,
    });

    expect(verdict.kind).toBe('passed');
    if (verdict.kind === 'passed')
      expect(verdict.print.filter((i) => i.tone === 'warn')).toHaveLength(1);
  });

  it('blocks on each print issue', () => {
    const verdict = checkVerdict({
      printKind: true,
      printCheck: {
        ...clean,
        issues: [
          '앞면의 문구: 문구가 비어 있습니다.',
          '뒷면의 사진: 사진을 넣어 주세요.',
        ],
      },
      options: options(),
      quote: quoted,
    });

    expect(verdict).toMatchObject({ kind: 'blocked', blocking: 2 });
  });

  it('blocks a template the editor has not checked', () => {
    const verdict = checkVerdict({
      printKind: true,
      printCheck: null,
      options: options(),
      quote: quoted,
    });

    expect(verdict).toMatchObject({ kind: 'blocked', blocking: 1 });
    if (verdict.kind === 'blocked')
      expect(verdict.print[0].detail).toBe('편집기에서 열어 저장하면 검사돼요');
  });

  it('blocks when the bleed differs from the wowpress work size or the quote fails', () => {
    const verdict = checkVerdict({
      printKind: true,
      printCheck: clean,
      options: options({ bleedMatches: false }),
      quote: { status: 'failed', reason: 'status 900' },
    });

    expect(verdict).toMatchObject({ kind: 'blocked', blocking: 2 });
  });

  it('waits while wowpress is still answering', () => {
    expect(
      checkVerdict({
        printKind: true,
        printCheck: clean,
        options: { status: 'loading' },
        quote: { status: 'idle' },
      }).kind
    ).toBe('checking');
    expect(
      checkVerdict({
        printKind: true,
        printCheck: clean,
        options: options(),
        quote: { status: 'loading' },
      }).kind
    ).toBe('checking');
  });

  it('calls a kind or size without an order spec unsupported', () => {
    expect(
      checkVerdict({
        printKind: false,
        printCheck: clean,
        options: options(),
        quote: quoted,
      }).kind
    ).toBe('unsupported');
    expect(
      checkVerdict({
        printKind: true,
        printCheck: clean,
        options: { status: 'unsupported' },
        quote: quoted,
      }).kind
    ).toBe('unsupported');
  });
});

describe('isUnsupportedSizeError', () => {
  it('matches only the core 400 for a size without an order spec', () => {
    expect(
      isUnsupportedSizeError(400, 'Unsupported size for bizcard: 100x100')
    ).toBe(true);
    expect(isUnsupportedSizeError(400, '다른 이유')).toBe(false);
    expect(
      isUnsupportedSizeError(500, 'Unsupported size for bizcard: 100x100')
    ).toBe(false);
  });
});

const detail = (
  printCheck: AdminAlmondTemplateDetailDto['printCheck'],
  updatedAt = '2026-12-02T01:00:00Z'
): AdminAlmondTemplateDetailDto => ({
  id: 't1',
  title: '명함',
  productId: 'p1',
  kind: 'bizcard',
  size: '90x50',
  colors: [],
  industry: null,
  purpose: null,
  printsBack: true,
  status: 'draft',
  createdBy: 'u1',
  updatedBy: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt,
  design: {},
  printCheck,
});

describe('freshCheckGate', () => {
  it('lets an unchanged clean template through', () => {
    expect(freshCheckGate(detail(clean), options())).toEqual({ allow: true });
  });

  it('blocks when the fresh check has issues', () => {
    expect(
      freshCheckGate(
        detail({ ...clean, issues: ['앞면의 문구: 문구가 비어 있습니다.'] }),
        options()
      )
    ).toEqual({ allow: false, reason: DESIGN_CHANGED });
  });

  it('blocks when the design changed without a check', () => {
    expect(freshCheckGate(detail(null), options())).toEqual({
      allow: false,
      reason: DESIGN_CHANGED,
    });
  });

  it('blocks when wowpress is not confirmed', () => {
    expect(freshCheckGate(detail(clean), { status: 'loading' })).toEqual({
      allow: false,
      reason: WOWPRESS_UNCHECKED,
    });
    expect(
      freshCheckGate(detail(clean), options({ bleedMatches: false }))
    ).toMatchObject({ allow: false });
  });
});

describe('readFreshGate', () => {
  it('judges the template it just read, not the one on screen', async () => {
    const refresh = jest.fn().mockResolvedValue(detail(null));

    await expect(readFreshGate(refresh, options())).resolves.toEqual({
      allow: false,
      reason: DESIGN_CHANGED,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('hands back the fresh template so a newer design rebuilds the preview image', async () => {
    const fresh = detail(clean, '2026-12-02T02:00:00Z');

    await expect(
      readFreshGate(() => Promise.resolve(fresh), options())
    ).resolves.toEqual({ allow: true, fresh });
  });

  it('blocks when the template cannot be read again', async () => {
    await expect(
      readFreshGate(() => Promise.reject(new Error('offline')), options())
    ).resolves.toEqual({ allow: false, reason: TEMPLATE_UNREAD });
  });
});
