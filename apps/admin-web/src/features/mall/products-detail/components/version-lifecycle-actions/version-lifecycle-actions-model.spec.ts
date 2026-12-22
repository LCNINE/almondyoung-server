import {
  formatVersionLifecycleError,
  getVersionLifecycleActions,
  getVersionLifecycleDeleteSuccessHref,
  getPublishGapLabel,
  getPublishGaps,
  PUBLISH_GAP_LABELS,
  isPublishBlocked,
} from './version-lifecycle-actions-model';

describe('version lifecycle actions model', () => {
  it('exposes publish and delete draft actions for draft version detail views', () => {
    expect(
      getVersionLifecycleActions({
        source: 'version',
        status: 'draft',
        versionId: 'ver-draft',
      })
    ).toEqual({
      canPublish: true,
      canDeleteDraft: true,
    });

    expect(
      getVersionLifecycleActions({
        source: 'master',
        status: 'active',
        versionId: null,
      })
    ).toEqual({
      canPublish: false,
      canDeleteDraft: false,
    });
  });

  it('exposes publish but not delete draft actions for inactive version detail views', () => {
    expect(
      getVersionLifecycleActions({
        source: 'version',
        status: 'inactive',
        versionId: 'ver-inactive',
      })
    ).toEqual({
      canPublish: true,
      canDeleteDraft: false,
    });
  });

  it('routes draft delete success to the product list instead of active detail', () => {
    expect(getVersionLifecycleDeleteSuccessHref()).toBe('/mall/products-list');
  });

  it('formats backend validation errors from common response shapes', () => {
    expect(
      formatVersionLifecycleError({
        response: {
          message: 'Publish validation failed',
          errors: [
            'variantCode duplicates active variants',
            { message: 'price calculation failed' },
          ],
        },
      })
    ).toEqual({
      title: 'Publish validation failed',
      details: [
        'variantCode duplicates active variants',
        'price calculation failed',
      ],
    });

    expect(
      formatVersionLifecycleError({
        response: {
          message: ['name should not be empty', 'base price is missing'],
        },
      })
    ).toEqual({
      title: '발행할 수 없습니다.',
      details: ['name should not be empty', 'base price is missing'],
    });

    expect(formatVersionLifecycleError(new Error('Network failed'))).toEqual({
      title: 'Network failed',
      details: [],
    });
  });

  it('splits newline-separated Core publish validation messages into details', () => {
    expect(
      formatVersionLifecycleError({
        response: {
          message:
            'Invalid calculated prices: \n' +
            'Variant variant-1: price calculation failed - missing rule\n' +
            'Variant variant-2: membership price is -100 (must be >= 0)',
        },
      })
    ).toEqual({
      title: 'Invalid calculated prices:',
      details: [
        'Variant variant-1: price calculation failed - missing rule',
        'Variant variant-2: membership price is -100 (must be >= 0)',
      ],
    });
  });

  describe('getVersionLifecycleActions — 일괄 세션 잠금', () => {
    const locked = {
      source: 'version' as const,
      status: 'draft' as const,
      versionId: 'v1',
      bulkSessionId: 'session-1',
    };

    it('세션에 잠긴 draft 는 발행도 삭제도 못 한다 — 서버가 둘 다 409 다', () => {
      expect(getVersionLifecycleActions(locked)).toEqual({
        canPublish: false,
        canDeleteDraft: false,
      });
    });

    it('잠기지 않은 draft 는 평소대로다', () => {
      expect(
        getVersionLifecycleActions({ ...locked, bulkSessionId: null })
      ).toEqual({
        canPublish: true,
        canDeleteDraft: true,
      });
    });

    it('inactive 버전도 세션에 잠겨 있으면 발행하지 못한다', () => {
      expect(
        getVersionLifecycleActions({ ...locked, status: 'inactive' })
      ).toEqual({ canPublish: false, canDeleteDraft: false });
    });
  });
});

describe('getPublishGaps — 발행은 막지 않고, 빠진 것을 발행 전에 한 번 보인다', () => {
  const image = { id: 'i1', fileId: 'f1', isPrimary: true, sortOrder: 0 };

  it('판매가 규칙과 대표 이미지가 있으면 빠진 것이 없다', () => {
    expect(getPublishGaps({ basePriceRuleCount: 1, images: [image] })).toEqual([]);
  });

  it('판매가 규칙이 없으면 판매가 0원으로 발행된다고 알린다', () => {
    expect(getPublishGaps({ basePriceRuleCount: 0, images: [image] })).toEqual([
      'price',
    ]);
  });

  it('대표 이미지가 없으면 알린다 — 이미지가 있어도 대표가 없으면 같다', () => {
    expect(getPublishGaps({ basePriceRuleCount: 1, images: [] })).toEqual(['image']);
    expect(
      getPublishGaps({ basePriceRuleCount: 1, images: [{ ...image, isPrimary: false }] })
    ).toEqual(['image']);
  });

  it('가격 규칙을 아직 못 읽었으면 판매가는 «확인 못 함»으로 알린다', () => {
    expect(getPublishGaps({ basePriceRuleCount: null, images: [image] })).toEqual([
      'price-unknown',
    ]);
  });
});

describe('판매가가 빠진 draft 와 되돌리기', () => {
  const images = [{ isPrimary: true }];

  it('draft 는 발행할 수 없고, 판매가를 먼저 정하라고 알린다', () => {
    const gaps = getPublishGaps({
      status: 'draft',
      basePriceRuleCount: 0,
      unpricedVariantCount: 2,
      images,
    });

    expect(isPublishBlocked('draft', gaps)).toBe(true);
    expect(getPublishGapLabel('price', 'draft')).toBe('판매가를 정해야 판매를 시작할 수 있어요.');
  });

  it('일부 옵션만 판매가가 없는 draft 도 판매가 빠짐이다', () => {
    expect(getPublishGaps({ status: 'draft', basePriceRuleCount: 1, unpricedVariantCount: 1, images })).toEqual([
      'price',
    ]);
  });

  it('이전 버전 되돌리기는 지금 문구로 그대로 발행할 수 있다', () => {
    const gaps = getPublishGaps({ status: 'inactive', basePriceRuleCount: 0, images });

    expect(gaps).toEqual(['price']);
    expect(isPublishBlocked('inactive', gaps)).toBe(false);
    expect(getPublishGapLabel('price', 'inactive')).toBe(PUBLISH_GAP_LABELS.price);
  });

  it('draft 라도 이미지만 빠지면 발행할 수 있다', () => {
    const gaps = getPublishGaps({ status: 'draft', basePriceRuleCount: 1, images: [] });

    expect(isPublishBlocked('draft', gaps)).toBe(false);
  });

  it('판매 중인 옵션이 하나도 없는 draft 는 규칙이 없어도 막지 않는다', () => {
    const gaps = getPublishGaps({ status: 'draft', basePriceRuleCount: 0, unpricedVariantCount: 0, images });

    expect(gaps).toEqual([]);
    expect(isPublishBlocked('draft', gaps)).toBe(false);
  });
});
