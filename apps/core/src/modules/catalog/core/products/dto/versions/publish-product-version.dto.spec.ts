import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PublishProductVersionDto } from './publish-product-version.dto';

describe('PublishProductVersionDto', () => {
  it('keeps legacy empty publish requests valid', async () => {
    expect(await validate(plainToInstance(PublishProductVersionDto, {}))).toEqual([]);
  });

  it('accepts only the supported bulk origin and a UUID expected head', async () => {
    expect(
      await validate(
        plainToInstance(PublishProductVersionDto, {
          origin: 'bulk_import',
          expectedActiveVersionId: '019ff088-3f26-74ae-a6b2-b8180bc5a22b',
        }),
      ),
    ).toEqual([]);
    expect(
      (await validate(plainToInstance(PublishProductVersionDto, { origin: 'skip-events' }))).length,
    ).toBeGreaterThan(0);
    expect(
      (await validate(plainToInstance(PublishProductVersionDto, { expectedActiveVersionId: 'invalid' }))).length,
    ).toBeGreaterThan(0);
  });

  it('판매 중인 버전이 없다는 뜻의 null 은 받고, 빠진 값과 구분된다', async () => {
    const none = plainToInstance(PublishProductVersionDto, { expectedActiveVersionId: null });
    const missing = plainToInstance(PublishProductVersionDto, {});

    expect(await validate(none)).toEqual([]);
    expect(none.expectedActiveVersionId).toBeNull();
    expect(missing.expectedActiveVersionId).toBeUndefined();
  });

  it('본 작성자는 UUID 나 null 만 받고, 빠진 값과 구분된다', async () => {
    const id = '019ff088-3f26-74ae-a6b2-b8180bc5a22b';
    const none = plainToInstance(PublishProductVersionDto, { expectedOwnerId: null });

    expect(await validate(plainToInstance(PublishProductVersionDto, { expectedOwnerId: id }))).toEqual([]);
    expect(await validate(none)).toEqual([]);
    expect(none.expectedOwnerId).toBeNull();
    expect((await validate(plainToInstance(PublishProductVersionDto, { expectedOwnerId: 'x' }))).length).toBe(1);
  });

  it('함께 적용할 재고 연결과 판매 방식을 받는다', async () => {
    const variantId = '019ff088-3f26-74ae-a6b2-b8180bc5a22b';
    const skuId = '019ff088-3f26-74ae-a6b2-b8180bc5a22c';
    const dto = plainToInstance(PublishProductVersionDto, {
      heldStock: [
        {
          variantId,
          links: [{ skuId, quantity: 2 }],
          policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' },
          expected: { links: [], policy: { availabilityOverride: null, comingSoonDate: null } },
        },
      ],
    });

    expect(await validate(dto)).toEqual([]);
  });

  it.each([
    ['본 값이 없는 항목', [{ variantId: '019ff088-3f26-74ae-a6b2-b8180bc5a22b', policy: { discontinuing: true } }]],
    [
      '재고를 새로 만들라는 연결',
      [{ variantId: '019ff088-3f26-74ae-a6b2-b8180bc5a22b', links: [{ newSku: { name: 'x' } }], expected: {} }],
    ],
    [
      '같은 옵션이 두 번',
      [
        { variantId: '019ff088-3f26-74ae-a6b2-b8180bc5a22b', policy: { discontinuing: true }, expected: {} },
        { variantId: '019FF088-3F26-74AE-A6B2-B8180BC5A22B', policy: { discontinuing: true }, expected: {} },
      ],
    ],
    ['500개를 넘는 목록', Array.from({ length: 501 }, () => ({}))],
  ])('%s 은 거절한다', async (_name, heldStock) => {
    expect((await validate(plainToInstance(PublishProductVersionDto, { heldStock }))).length).toBeGreaterThan(0);
  });
});
