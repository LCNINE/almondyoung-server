import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { QnaService } from './qna.service';

describe('QnaService.getQuestion — 삭제된 문의', () => {
  const deletedQuestion = { id: 'q1', userId: 'u1', isSecret: false, deletedAt: new Date('2026-10-20T00:00:00Z') };

  // 조회 조건에 삭제 제외가 들어 있으면 DB 처럼 삭제된 행을 돌려주지 않는다.
  function makeService() {
    const dialect = new PgDialect();
    const tx = {
      select: () => ({
        from: () => ({
          where: (cond: SQL) => {
            const { sql } = dialect.sqlToQuery(cond);
            const rows = sql.includes('"deleted_at" is null') ? [] : [deletedQuestion];
            return Object.assign(Promise.resolve(rows), { orderBy: () => Promise.resolve([]) });
          },
        }),
      }),
    };
    const service = new QnaService({ db: { transaction: (fn: (t: unknown) => unknown) => fn(tx) } } as never, {} as never);
    jest.spyOn(service as never, 'fetchMediaFileIdsByQuestionIds').mockResolvedValue(new Map() as never);
    jest.spyOn(service as never, 'fetchAnswersByQuestionIds').mockResolvedValue(new Map() as never);
    return service;
  }

  it('관리자는 삭제된 문의 상세를 연다 — 목록의 삭제됨 필터에서 들어온다', async () => {
    const question = await makeService().getQuestion('q1', null, true);
    expect(question.deletedAt).toEqual(deletedQuestion.deletedAt);
  });

  it('고객에게 삭제된 문의는 없는 문의다', async () => {
    await expect(makeService().getQuestion('q1', 'u1', false)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('QnaService.createQuestion — 문의한 주문', () => {
  function makeService() {
    const inserted: Record<string, unknown>[] = [];
    const tx = {
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          inserted.push(row);

          return { returning: () => Promise.resolve([{ id: 'q1', ...row }]) };
        },
      }),
    };
    const service = new QnaService({ db: { transaction: (fn: (t: unknown) => unknown) => fn(tx) } } as never, {} as never);
    jest.spyOn(service as never, 'insertQuestionMedia').mockResolvedValue(undefined as never);

    return { service, inserted };
  }

  const base = { nickname: '고객', category: 'delivery' as const, subCategory: 'delay', title: 't', content: 'c' };

  it('고른 주문과 주문 라인을 중복 없이 저장한다', async () => {
    const { service, inserted } = makeService();
    await service.createQuestion('u1', {
      ...base,
      orderId: 'order_1',
      orderDisplayId: 10482,
      orderLineItemIds: ['l1', 'l1', 'l2'],
    });

    expect(inserted[0]).toMatchObject({ orderId: 'order_1', orderDisplayId: 10482, orderLineItemIds: ['l1', 'l2'] });
  });

  it('주문 없이 주문 라인만 오면 거절한다', async () => {
    const { service } = makeService();

    await expect(service.createQuestion('u1', { ...base, orderLineItemIds: ['l1'] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('주문을 고르지 않은 문의는 빈 주문으로 저장한다', async () => {
    const { service, inserted } = makeService();
    await service.createQuestion('u1', base);

    expect(inserted[0]).toMatchObject({ orderId: null, orderDisplayId: null, orderLineItemIds: [] });
  });
});

describe('QnaService.updateAnswer — 이전 버전 보관', () => {
  const writtenAt = new Date('2026-12-14T14:52:00Z');
  const existing = { id: 'a1', questionId: 'q1', adminUserId: 'admin-a', content: 'old', createdAt: writtenAt, updatedAt: writtenAt };

  function makeService(current: typeof existing | undefined) {
    const inserted: Record<string, unknown>[] = [];
    const updated: Record<string, unknown>[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({ for: () => Promise.resolve(current ? [current] : []) }),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          inserted.push(row);

          return Promise.resolve();
        },
      }),
      update: () => ({
        set: (row: Record<string, unknown>) => {
          updated.push(row);

          return { where: () => ({ returning: () => Promise.resolve([{ ...existing, ...row }]) }) };
        },
      }),
    };
    const service = new QnaService({ db: { transaction: (fn: (t: unknown) => unknown) => fn(tx) } } as never, {} as never);

    return { service, inserted, updated };
  }

  it('덮어쓰기 전 버전을 이력에 남긴다', async () => {
    const { service, inserted, updated } = makeService(existing);
    const answer = await service.updateAnswer('admin-b', 'q1', { content: 'new' });

    expect(inserted).toEqual([{ answerId: 'a1', adminUserId: 'admin-a', content: 'old', writtenAt }]);
    expect(updated[0]).toMatchObject({ content: 'new', adminUserId: 'admin-b' });
    expect(answer.content).toBe('new');
  });

  it('내용이 같으면 이력도 수정도 남기지 않는다', async () => {
    const { service, inserted, updated } = makeService(existing);
    const answer = await service.updateAnswer('admin-b', 'q1', { content: 'old' });

    expect(inserted).toEqual([]);
    expect(updated).toEqual([]);
    expect(answer).toBe(existing);
  });

  it('답변이 없으면 NotFound', async () => {
    const { service } = makeService(undefined);

    await expect(service.updateAnswer('admin-b', 'q1', { content: 'new' })).rejects.toBeInstanceOf(NotFoundException);
  });
});
