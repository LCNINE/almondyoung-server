import {
  csCaseCommentAttachments,
  csCaseCommentMentions,
  csCaseComments,
  csCaseEvents,
  csCaseLabels,
  csCases,
} from '../schema/customer-service.schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { ForbiddenException } from '@nestjs/common';
import { BadRequestError, ConflictError } from '@app/shared';
import { makeFakeDb } from '../__fixtures__/fake-db';
import { CsCasesService } from './cs-cases.service';

function makeOrderLinkGuardFixture(caseCustomerId: string | null, orderCustomerId: string | null) {
  const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
  const orderId = 'bbbbbbbb-0000-4000-8000-000000000001';
  const actorId = 'eeeeeeee-0000-4000-8000-000000000001';
  const seed = new Map<unknown, any[]>();
  seed.set(csCases, [{ id: caseId, subject: '합성 사례', customerId: caseCustomerId, createdBy: actorId }]);
  seed.set(wmsTables.salesOrders, [{ id: orderId, customerId: orderCustomerId }]);
  const { db, state } = makeFakeDb(seed);
  const tenant = { tenantId: () => 'synthetic-tenant' };
  (db as any).currentDatabaseKey = () => 'synthetic-tenant';
  return { service: new CsCasesService(db as any, tenant as any), db, state, caseId, orderId, actorId };
}

describe('CsCasesService.createBusinessLink CS 주문 경계', () => {
  const customerId = 'cccccccc-0000-4000-8000-000000000001';

  it.each(['forward', 'reverse'] as const)('allows a matching ID-only pair in %s direction', async (direction) => {
    const { service, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(customerId, customerId);
    const dto =
      direction === 'forward'
        ? { target: { type: 'sales_order', id: orderId }, relationName: 'opened_for_sales_order' }
        : {
            source: { type: 'sales_order', id: orderId },
            target: { type: 'cs_case', id: caseId },
            relationName: 'opened_for_sales_order',
          };

    await service.createBusinessLink(caseId, dto, undefined, actorId);

    expect(state.get(wmsTables.businessLinks)).toHaveLength(1);
  });

  it('allows the pair on a single database without a router when the tenant is known', async () => {
    const { service, db, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(customerId, customerId);
    (db as any).currentDatabaseKey = () => undefined;

    await service.createBusinessLink(
      caseId,
      { target: { type: 'sales_order', id: orderId }, relationName: 'opened_for_sales_order' },
      undefined,
      actorId,
    );

    expect(state.get(wmsTables.businessLinks)).toHaveLength(1);
  });

  it.each([null, 'dddddddd-0000-4000-8000-000000000001'])('rejects missing or mismatched customer ID', async (id) => {
    const { service, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(id, customerId);

    await expect(
      service.createBusinessLink(
        caseId,
        {
          target: { type: 'sales_order', id: orderId },
          relationName: 'opened_for_sales_order',
        },
        undefined,
        actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(state.get(wmsTables.businessLinks)).toHaveLength(0);
  });

  it('rejects an external reference and mixed ID/reference without a link', async () => {
    const { service, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(customerId, customerId);
    for (const target of [
      { type: 'sales_order', externalRef: 'synthetic' },
      { type: 'sales_order', id: orderId, externalRef: 'synthetic' },
    ]) {
      await expect(
        service.createBusinessLink(caseId, { target, relationName: 'opened_for_sales_order' }, undefined, actorId),
      ).rejects.toBeInstanceOf(BadRequestError);
    }
    expect(state.get(wmsTables.businessLinks)).toHaveLength(0);
  });

  it('rejects a tenant context and database mismatch before case lookup', async () => {
    const { service, db, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(customerId, customerId);
    (db as any).currentDatabaseKey = () => 'another-tenant';

    await expect(
      service.createBusinessLink(
        caseId,
        {
          target: { type: 'sales_order', id: orderId },
          relationName: 'opened_for_sales_order',
        },
        undefined,
        actorId,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(state.get(wmsTables.businessLinks)).toHaveLength(0);
  });

  it.each([null, 'ffffffff-0000-4000-8000-000000000001'])(
    'rejects case creator %s even when assignedTo names the actor',
    async (creatorId) => {
      const { service, state, caseId, orderId, actorId } = makeOrderLinkGuardFixture(customerId, customerId);
      Object.assign(state.get(csCases)[0], { createdBy: creatorId, assignedTo: actorId });

      await expect(
        service.createBusinessLink(
          caseId,
          { target: { type: 'sales_order', id: orderId }, relationName: 'opened_for_sales_order' },
          undefined,
          actorId,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(state.get(wmsTables.businessLinks)).toHaveLength(0);
    },
  );

  it('keeps non-order external-reference links available', async () => {
    const { service, state, caseId } = makeOrderLinkGuardFixture(null, null);

    await service.createBusinessLink(caseId, {
      target: { type: 'wallet_refund', externalRef: 'synthetic' },
      relationName: 'related',
    });

    expect(state.get(wmsTables.businessLinks)).toHaveLength(1);
  });
});

type TimelineItem = {
  kind: string;
  mentions?: string[];
  attachmentFileIds?: string[];
};

describe('CsCasesService.create', () => {
  it('creates a ticket with defaults and stamps the operator', async () => {
    const { db, state } = makeFakeDb();
    const service = new CsCasesService(db as any);

    const created = await service.create(
      { subject: '상품 불량 문의', description: '카톡 내용 요약', externalThreadRef: '카톡상담방 A' },
      'operator-1',
    );

    expect(state.get(csCases)).toHaveLength(1);
    expect(created).toMatchObject({
      subject: '상품 불량 문의',
      status: 'open',
      priority: 'normal',
      sourceChannel: 'kakao',
      externalThreadRef: '카톡상담방 A',
      createdBy: 'operator-1',
      labelIds: [],
    });
    expect(created).not.toHaveProperty('timeline');
  });
});

describe('CsCasesService.updateStatus', () => {
  it('closes a ticket, sets closedAt, and records a status_changed event', async () => {
    const { db, state } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x' }, 'op-1');

    const updated = await service.updateStatus(created.id, 'closed', 'op-2');

    expect(updated.status).toBe('closed');
    expect(updated.closedAt).not.toBeNull();
    const events = state.get(csCaseEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'status_changed',
      actorId: 'op-2',
      payload: { from: 'open', to: 'closed' },
    });
  });

  it('reopening clears closedAt', async () => {
    const { db } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x' }, 'op-1');
    await service.updateStatus(created.id, 'closed', 'op-1');

    const reopened = await service.updateStatus(created.id, 'open', 'op-1');

    expect(reopened.status).toBe('open');
    expect(reopened.closedAt).toBeNull();
  });

  it('is a no-op event when status is unchanged', async () => {
    const { db, state } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x' }, 'op-1');

    await service.updateStatus(created.id, 'open', 'op-1');

    expect(state.get(csCaseEvents)).toHaveLength(0);
  });

  it('returns a summary with existing labelIds and no timeline', async () => {
    const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const seed = new Map<unknown, any[]>();
    seed.set(csCases, [{ id: caseId, subject: 'x', status: 'open' }]);
    seed.set(csCaseLabels, [
      { id: 'cl1', csCaseId: caseId, labelId: 'label-a' },
      { id: 'cl2', csCaseId: caseId, labelId: 'label-b' },
    ]);
    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const updated = await service.updateStatus(caseId, 'pending', 'op-1');

    expect(updated).toMatchObject({ id: caseId, status: 'pending', labelIds: ['label-a', 'label-b'] });
    expect(updated).not.toHaveProperty('timeline');
  });
});

describe('CsCasesService.assign', () => {
  it('assigns an owner and records an assigned event', async () => {
    const { db, state } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x' }, 'op-1');

    const updated = await service.assign(created.id, 'agent-9', 'op-1');

    expect(updated.assignedTo).toBe('agent-9');
    expect(state.get(csCaseEvents)[0]).toMatchObject({
      type: 'assigned',
      payload: { from: null, to: 'agent-9' },
    });
  });

  it('unassigns and records an unassigned event', async () => {
    const { db, state } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x', assignedTo: 'agent-9' } as any, 'op-1');

    const updated = await service.assign(created.id, null, 'op-1');

    expect(updated.assignedTo).toBeNull();
    expect(state.get(csCaseEvents)[0]).toMatchObject({
      type: 'unassigned',
      payload: { from: 'agent-9' },
    });
  });

  it('rejects assigning to the current owner', async () => {
    const { db } = makeFakeDb();
    const service = new CsCasesService(db as any);
    const created = await service.create({ subject: 'x', assignedTo: 'agent-9' } as any, 'op-1');

    await expect(service.assign(created.id, 'agent-9', 'op-1')).rejects.toThrow('already assigned');
  });

  it('returns a summary with existing labelIds and no timeline', async () => {
    const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const seed = new Map<unknown, any[]>();
    seed.set(csCases, [{ id: caseId, subject: 'x', status: 'open', assignedTo: null }]);
    seed.set(csCaseLabels, [{ id: 'cl1', csCaseId: caseId, labelId: 'label-a' }]);
    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const updated = await service.assign(caseId, 'agent-9', 'op-1');

    expect(updated).toMatchObject({ id: caseId, assignedTo: 'agent-9', labelIds: ['label-a'] });
    expect(updated).not.toHaveProperty('timeline');
  });
});

describe('CsCasesService.getOne timeline', () => {
  it('merges comments, events, and business links ordered by occurredAt, with labelIds', async () => {
    const seed = new Map<unknown, any[]>();
    const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
    seed.set(csCases, [
      {
        id: caseId,
        status: 'open',
        priority: 'normal',
        subject: 'x',
        metadata: {},
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-20T00:00:00Z'),
      },
    ]);
    seed.set(csCaseComments, [
      {
        id: 'c1',
        csCaseId: caseId,
        authorId: 'op-1',
        body: '카톡으로 이렇게 답함',
        editedAt: null,
        deletedAt: null,
        createdAt: new Date('2026-06-20T00:02:00Z'),
      },
    ]);
    seed.set(csCaseCommentMentions, [{ id: 'm1', commentId: 'c1', mentionedUserId: 'agent-2' }]);
    seed.set(csCaseCommentAttachments, [{ id: 'a1', commentId: 'c1', csCaseId: caseId, fileId: 'file_123' }]);
    seed.set(csCaseEvents, [
      {
        id: 'e1',
        csCaseId: caseId,
        type: 'status_changed',
        actorId: 'op-1',
        payload: { from: 'open', to: 'pending' },
        occurredAt: new Date('2026-06-20T00:01:00Z'),
      },
    ]);
    seed.set(wmsTables.businessLinks, [
      {
        id: 'l1',
        sourceType: 'cs_case',
        sourceId: caseId,
        sourceExternalRef: null,
        targetType: 'sales_order',
        targetId: 'so-1',
        targetExternalRef: null,
        relationName: 'opened_for_sales_order',
        metadata: {},
        occurredAt: new Date('2026-06-20T00:03:00Z'),
        createdAt: new Date('2026-06-20T00:03:00Z'),
      },
    ]);
    seed.set(csCaseLabels, [{ id: 'cl1', csCaseId: caseId, labelId: 'label-1' }]);

    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const result = await service.getOne(caseId);

    expect(result.labelIds).toEqual(['label-1']);
    const timeline = result.timeline as TimelineItem[];
    expect(timeline.map((t) => t.kind)).toEqual(['event', 'comment', 'business_link']);
    const comment = timeline.find((t) => t.kind === 'comment');
    expect(comment?.mentions).toEqual(['agent-2']);
    expect(comment?.attachmentFileIds).toEqual(['file_123']);
  });

  it('returns comment attachment file IDs ordered by stored sortOrder', async () => {
    const seed = new Map<unknown, any[]>();
    const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
    seed.set(csCases, [
      {
        id: caseId,
        status: 'open',
        priority: 'normal',
        subject: 'x',
        metadata: {},
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-20T00:00:00Z'),
      },
    ]);
    seed.set(csCaseComments, [
      {
        id: 'c1',
        csCaseId: caseId,
        authorId: 'op-1',
        body: 'attachments',
        editedAt: null,
        deletedAt: null,
        createdAt: new Date('2026-06-20T00:02:00Z'),
      },
    ]);
    seed.set(csCaseCommentAttachments, [
      { id: 'a2', commentId: 'c1', csCaseId: caseId, fileId: 'file_second', sortOrder: 1 },
      { id: 'a1', commentId: 'c1', csCaseId: caseId, fileId: 'file_first', sortOrder: 0 },
    ]);

    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const result = await service.getOne(caseId);

    const comment = (result.timeline as TimelineItem[]).find((t) => t.kind === 'comment');
    expect(comment?.attachmentFileIds).toEqual(['file_first', 'file_second']);
  });
});

describe('CsCasesService.list', () => {
  it('완료 필터에서 진행 중 사례를 제외한다', async () => {
    const seed = new Map<unknown, any[]>();
    seed.set(csCases, [
      {
        id: 'aaaaaaaa-0000-4000-8000-000000000001',
        status: 'open',
        priority: 'normal',
        subject: '진행 중',
        metadata: {},
        createdAt: new Date('2026-12-09T00:00:00Z'),
        updatedAt: new Date('2026-12-09T00:00:00Z'),
      },
      {
        id: 'aaaaaaaa-0000-4000-8000-000000000002',
        status: 'closed',
        priority: 'normal',
        subject: '완료',
        metadata: {},
        createdAt: new Date('2026-12-09T00:01:00Z'),
        updatedAt: new Date('2026-12-09T00:01:00Z'),
      },
    ]);
    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const result = await service.list({ state: 'closed' });

    expect(result.map((item) => item.subject)).toEqual(['완료']);
  });

  it('includes applied labelIds for each listed ticket', async () => {
    const caseA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const caseB = 'aaaaaaaa-0000-4000-8000-000000000002';
    const seed = new Map<unknown, any[]>();
    seed.set(csCases, [
      {
        id: caseA,
        status: 'open',
        priority: 'normal',
        subject: 'a',
        metadata: {},
        createdAt: new Date('2026-06-20T00:01:00Z'),
        updatedAt: new Date('2026-06-20T00:01:00Z'),
      },
      {
        id: caseB,
        status: 'open',
        priority: 'normal',
        subject: 'b',
        metadata: {},
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-20T00:00:00Z'),
      },
    ]);
    seed.set(csCaseLabels, [
      { id: 'cl1', csCaseId: caseA, labelId: 'label-a' },
      { id: 'cl2', csCaseId: caseA, labelId: 'label-b' },
      { id: 'cl3', csCaseId: caseB, labelId: 'label-c' },
    ]);
    const { db } = makeFakeDb(seed);
    const service = new CsCasesService(db as any);

    const result = await service.list();

    expect(result.find((row) => row.id === caseA)?.labelIds).toEqual(['label-a', 'label-b']);
    expect(result.find((row) => row.id === caseB)?.labelIds).toEqual(['label-c']);
    expect(result[0]).not.toHaveProperty('timeline');
  });
});
