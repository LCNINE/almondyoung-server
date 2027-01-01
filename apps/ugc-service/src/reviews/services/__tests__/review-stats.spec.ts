import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { ReviewsService } from '../reviews.service';

const PRODUCT_ID = '550e8400-e29b-41d4-a716-446655440000';
const REVIEW_ID = '660e8400-e29b-41d4-a716-446655440001';

interface RatingRow {
  rating: number;
  count: number;
}

/**
 * 리뷰를 지우면(`deleteByAdmin`) 그 상품 통계가 다시 계산돼 나간다 — 공식을 따로 부르지 않고 이 길로 잰다.
 * 상품 집계는 `groupBy` 로, 전체 평균은 `groupBy` 없이 끝나므로 그 차이로 어느 쿼리인지 가른다.
 */
function setup(options: { product?: RatingRow[]; all?: { reviewCount: number; ratingSum: number }; found?: boolean }) {
  const wheres: string[] = [];
  const updated = (options.found ?? true) ? [{ id: REVIEW_ID, productId: PRODUCT_ID }] : [];
  const tx = {
    update: () => ({ set: () => ({ where: () => ({ returning: () => Promise.resolve(updated) }) }) }),
    select: () => {
      const query = {
        from: () => query,
        where: (condition: SQL) => {
          wheres.push(new PgDialect().sqlToQuery(condition).sql);
          return query;
        },
        groupBy: () => Promise.resolve(options.product ?? []),
        then: (resolve: (rows: unknown[]) => unknown) =>
          Promise.resolve([options.all ?? { reviewCount: 0, ratingSum: 0 }]).then(resolve),
      };
      return query;
    },
  };
  const publish = jest.fn<Promise<void>, [{ bayesianReviewScore: number }]>(() => Promise.resolve());
  const service = new ReviewsService(
    { db: { transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } } as never,
    {} as never,
    { revokeForReview: () => Promise.resolve([]), revokeForReviews: () => Promise.resolve([]) } as never,
    {} as never,
    { publishProductReviewStatsChanged: publish } as never,
    { get: () => undefined } as never,
  );
  return { service, publish, tx, wheres };
}

/** 통계는 응답 뒤에 따로 나간다 */
const settled = () => new Promise((resolve) => setImmediate(resolve));

async function scoreOf(product: RatingRow[], all?: { reviewCount: number; ratingSum: number }): Promise<number> {
  const { service, publish } = setup({ product, all });
  await service.deleteByAdmin(REVIEW_ID);
  await settled();
  return publish.mock.calls[0][0].bayesianReviewScore;
}

describe('상품 리뷰 점수', () => {
  it('리뷰가 없으면 전체 평균이다', async () => {
    expect(await scoreOf([], { reviewCount: 100, ratingSum: 420 })).toBe(4.2);
  });

  it('쇼핑몰에 리뷰가 하나도 없으면 3.5 다', async () => {
    expect(await scoreOf([])).toBe(3.5);
  });

  it('리뷰가 적으면 전체 평균 쪽으로, 많으면 상품 평균 쪽으로 간다', async () => {
    // 전체 평균 3.5 를 리뷰 10개 몫으로 친다
    expect(await scoreOf([{ rating: 5, count: 1 }])).toBe(3.636); // (35 + 5) / 11
    expect(await scoreOf([{ rating: 5, count: 100 }])).toBe(4.864); // (35 + 500) / 110
  });
});

describe('리뷰 통계 발행', () => {
  it('별점별 개수와 평균을 싣는다', async () => {
    const { service, publish } = setup({
      product: [
        { rating: 5, count: 2 },
        { rating: 3, count: 1 },
      ],
    });
    await service.deleteByAdmin(REVIEW_ID);
    await settled();

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        productId: PRODUCT_ID,
        reviewCount: 3,
        averageRating: 4.3,
        ratingDistribution: { '1': 0, '2': 0, '3': 1, '4': 0, '5': 2 },
      }),
    );
  });

  it('숨긴 리뷰와 지운 리뷰는 세지 않는다', async () => {
    const { service, wheres } = setup({});
    await service.deleteByAdmin(REVIEW_ID);
    await settled();

    // 상품 집계와 전체 평균 둘 다
    expect(wheres).toHaveLength(2);
    for (const where of wheres) {
      expect(where).toContain('"status" = ');
      expect(where).toContain('"deleted_at" is null');
    }
  });

  it('발행이 실패해도 리뷰 삭제는 성공한다', async () => {
    const { service, publish } = setup({});
    publish.mockRejectedValueOnce(new Error('Kafka down'));

    await expect(service.deleteByAdmin(REVIEW_ID)).resolves.toBeUndefined();
    await settled();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('바깥 트랜잭션 안이면 발행하지 않는다 — 아직 커밋되지 않았다', async () => {
    const { service, publish, tx } = setup({});
    await service.deleteByAdmin(REVIEW_ID, tx as never);
    await settled();

    expect(publish).not.toHaveBeenCalled();
  });

  it('이미 지운 리뷰면 거절하고 발행하지 않는다', async () => {
    const { service, publish } = setup({ found: false });

    await expect(service.updateStatus(REVIEW_ID, 'hidden')).rejects.toThrow('Review not found');
    await settled();
    expect(publish).not.toHaveBeenCalled();
  });
});
