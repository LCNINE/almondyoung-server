import {
  PREVIEW_DRAFT,
  PREVIEW_READY,
  buildPreviewDraft,
  isPreviewReady,
  previewDraftMessage,
  previewUrl,
  shippingFeeOf,
  storefrontOrigin,
} from './preview-message';

const labels = (
  paper: string,
  side: string,
  qty: string,
  extras?: { group: string; value: string }[]
) => ({
  paper,
  side,
  qty,
  ...(extras ? { extras } : {}),
});

describe('buildPreviewDraft', () => {
  it('sends exactly the keys the storefront accepts', () => {
    const draft = buildPreviewDraft({
      name: '  명함 ',
      description: '샵 소개',
      shippingFee: 3000,
      selling: [
        { price: 15900, labels: labels('무코팅', '양면', '500매') },
        { price: 12900, labels: labels('무코팅', '단면', '500매') },
      ],
    });

    expect(Object.keys(previewDraftMessage(draft)).sort()).toEqual([
      'draft',
      'type',
    ]);
    expect(Object.keys(draft).sort()).toEqual([
      'description',
      'name',
      'options',
      'priceFrom',
      'shippingFee',
    ]);
    expect(draft).toEqual({
      name: '명함',
      priceFrom: 12900,
      shippingFee: 3000,
      options: [
        { group: '용지', values: ['무코팅'] },
        { group: '면', values: ['양면', '단면'] },
        { group: '수량', values: ['500매'] },
      ],
      description: '샵 소개',
    });
    expect(previewDraftMessage(draft).type).toBe(PREVIEW_DRAFT);
  });

  it('adds accessory groups and has no starting price without combos', () => {
    const withExtras = buildPreviewDraft({
      name: '배너',
      description: '',
      shippingFee: null,
      selling: [
        {
          price: 15000,
          labels: labels('PET', '단면', '1개', [
            { group: '거치대', value: '없음' },
          ]),
        },
        {
          price: 17200,
          labels: labels('PET', '단면', '1개', [
            { group: '거치대', value: '1개' },
          ]),
        },
      ],
    });
    expect(withExtras.options.at(-1)).toEqual({
      group: '거치대',
      values: ['없음', '1개'],
    });

    expect(
      buildPreviewDraft({
        name: 'a',
        description: '',
        shippingFee: null,
        selling: [],
      })
    ).toMatchObject({
      priceFrom: null,
      options: [],
    });
  });
});

describe('shippingFeeOf', () => {
  it('has a fee only for a flat policy', () => {
    expect(shippingFeeOf({ type: 'flat', baseFee: 3500 })).toBe(3500);
    expect(
      shippingFeeOf({
        type: 'conditional_free',
        baseFee: 3000,
        freeThreshold: 50000,
      })
    ).toBeNull();
    expect(shippingFeeOf(undefined)).toBeNull();
  });
});

describe('preview window', () => {
  it('builds the preview address on the storefront', () => {
    expect(storefrontOrigin('https://shop.example/')).toBe(
      'https://shop.example'
    );
    expect(storefrontOrigin('')).toBeNull();
    expect(previewUrl('https://shop.example/', 'kr', 'abc')).toBe(
      'https://shop.example/kr/almond-template/preview?template=abc'
    );
    expect(previewUrl('', 'kr', 'abc')).toBeNull();
  });

  it('trusts the ready signal only from the opened window on the storefront origin', () => {
    const opened = {};
    const event = {
      origin: 'https://shop.example',
      data: { type: PREVIEW_READY },
      source: opened,
    };

    expect(isPreviewReady(event, 'https://shop.example', opened)).toBe(true);
    expect(
      isPreviewReady(
        { ...event, origin: 'https://evil.example' },
        'https://shop.example',
        opened
      )
    ).toBe(false);
    expect(
      isPreviewReady({ ...event, source: {} }, 'https://shop.example', opened)
    ).toBe(false);
    expect(
      isPreviewReady(
        { ...event, data: { type: 'other' } },
        'https://shop.example',
        opened
      )
    ).toBe(false);
    expect(isPreviewReady(event, null, opened)).toBe(false);
    expect(isPreviewReady(event, 'https://shop.example', null)).toBe(false);
  });
});
