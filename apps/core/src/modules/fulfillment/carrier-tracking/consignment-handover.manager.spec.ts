import type { DbTx } from '../../inventory/schema/inventory.schema';
import type { FulfillmentCommandService } from '../services/fulfillment-command.service';
import {
  ConsignmentHandoverEmptyError,
  ConsignmentHandoverStaleError,
  ConsignmentRevocationStaleError,
} from './consignment-handover.errors';
import type { ConsignmentHandoverFact } from './consignment-handover.judge';
import { ConsignmentHandoverManager } from './consignment-handover.manager';
import type {
  ConsignmentHandoverStore,
  ConsignmentHandoverTarget,
  ConsignmentHandoverTargets,
} from './consignment-handover.ports';

const TX = {} as unknown as DbTx;
const NOW = new Date('2026-01-05T03:00:00Z');
const actor = { id: 'u-2', roles: [] };

function setup(targets: ConsignmentHandoverTarget[], existing: ConsignmentHandoverFact[] = []) {
  const saved: ConsignmentHandoverFact[] = [...existing];
  const calls: { canonicalRequest: unknown; idempotencyKey: string }[] = [];
  const commands = {
    execute: async (
      input: { commandType: string; idempotencyKey: string; canonicalRequest: unknown },
      handler: (tx: DbTx, id: string, hash: string) => Promise<{ response: unknown }>,
    ) => {
      calls.push(input);
      return (await handler(TX, 'cmd-1', 'hash')).response;
    },
  } as unknown as FulfillmentCommandService;
  const store: ConsignmentHandoverStore = {
    insert: async (_tx, _commandRequestId, rows) => {
      saved.push(...rows);
      return rows.map((_, i) => ({ id: `h-${saved.length + i}` }));
    },
    listFor: async (_tx, scope) => saved.filter((h) => scope.shipmentIds.includes(h.shipmentId)),
    previousFor: async (_tx, attemptIds) => {
      const latest = new Map<string, ConsignmentHandoverFact>();
      for (const h of saved.filter((x) => attemptIds.includes(x.dispatchAttemptId))) {
        const key = `${h.dispatchAttemptId}|${h.recordedBy}`;
        const prev = latest.get(key);
        if (!prev || h.handedOverAt > prev.handedOverAt) latest.set(key, h);
      }
      return [...latest.values()].sort((x, y) => x.handedOverAt.getTime() - y.handedOverAt.getTime());
    },
  };
  const lockedWith: string[][] = [];
  const targetPort: ConsignmentHandoverTargets = {
    lockAndJudge: async (_tx, _holderId, ids) => {
      lockedWith.push(ids);
      return targets;
    },
    lockAndJudgeShipments: (_tx, _holderId, ids) => {
      lockedWith.push(ids);
      return Promise.resolve(targets.filter((t) => ids.includes(t.shipmentId)));
    },
  };
  return { manager: new ConsignmentHandoverManager(commands, store, targetPort), saved, calls, lockedWith };
}

const target = (o: Partial<ConsignmentHandoverTarget>): ConsignmentHandoverTarget => ({
  shipmentId: 's-1',
  handoverDispatchAttemptId: 'a-1',
  trackingNo: '900000000001',
  salesOrderIds: ['o-1'],
  attention: null,
  ...o,
});

describe('위탁 송장 전달 기록', () => {
  it('고른 현재 번호마다 알린 번호·주문·담당자·시각을 남긴다', async () => {
    const { manager, saved } = setup([
      target({}),
      target({
        shipmentId: 's-2',
        handoverDispatchAttemptId: 'a-2',
        trackingNo: '900000000002',
        salesOrderIds: ['o-2', 'o-3'],
      }),
    ]);
    const result = await manager.record(
      { holderId: 'h', dispatchAttemptIds: ['a-2', 'a-1'], method: 'excel' },
      'k-1',
      actor,
      NOW,
    );
    expect(result).toEqual({ recorded: 2, handedOverAt: NOW.toISOString(), previouslyRecorded: [] });
    expect(saved).toEqual([
      {
        dispatchAttemptId: 'a-1',
        shipmentId: 's-1',
        salesOrderIds: ['o-1'],
        trackingNo: '900000000001',
        handedOverAt: NOW,
        recordedBy: 'u-2',
        method: 'excel',
        kind: 'handover',
      },
      {
        dispatchAttemptId: 'a-2',
        shipmentId: 's-2',
        salesOrderIds: ['o-2', 'o-3'],
        trackingNo: '900000000002',
        handedOverAt: NOW,
        recordedBy: 'u-2',
        method: 'excel',
        kind: 'handover',
      },
    ]);
  });

  it('하나라도 지금 알릴 번호가 아니면 아무것도 남기지 않고 다시 불러오라고 거절한다', async () => {
    const { manager, saved } = setup([target({ handoverDispatchAttemptId: 'a-new' })]);
    await expect(
      manager.record({ holderId: 'h', dispatchAttemptIds: ['a-1'], method: 'excel' }, 'k-1', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentHandoverStaleError);
    expect(saved).toEqual([]);
  });

  it('다른 화주 상자의 출고는 판정에 나오지 않아 바뀐 번호로 거절한다', async () => {
    const { manager } = setup([]);
    await expect(
      manager.record({ holderId: 'h', dispatchAttemptIds: ['a-x'], method: 'excel' }, 'k-1', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentHandoverStaleError);
  });

  it('빈 묶음은 받지 않는다', async () => {
    const { manager } = setup([]);
    await expect(
      manager.record({ holderId: 'h', dispatchAttemptIds: [], method: 'excel' }, 'k-1', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentHandoverEmptyError);
  });

  it('다른 담당자가 같은 번호를 먼저 남겼으면 그대로 하나 더 남기고 앞선 기록을 알려 준다', async () => {
    const earlier: ConsignmentHandoverFact = {
      dispatchAttemptId: 'a-1',
      shipmentId: 's-1',
      salesOrderIds: ['o-1'],
      trackingNo: '900000000001',
      handedOverAt: new Date('2026-01-05T02:55:00Z'),
      recordedBy: 'u-1',
      method: 'excel',
      kind: 'handover',
    };
    const { manager, saved } = setup([target({})], [earlier]);
    const result = await manager.record(
      { holderId: 'h', dispatchAttemptIds: ['a-1'], method: 'excel' },
      'k-2',
      actor,
      NOW,
    );
    expect(result.previouslyRecorded).toEqual([
      { dispatchAttemptId: 'a-1', recordedBy: 'u-1', handedOverAt: '2026-01-05T02:55:00.000Z' },
    ]);
    expect(saved).toHaveLength(2);
  });

  it('앞선 기록은 출고·담당자마다 가장 늦은 한 줄만 알려 준다 — 같은 사람이 여러 번 남겨도 응답이 늘지 않는다', async () => {
    const earlier = (recordedBy: string, at: string): ConsignmentHandoverFact => ({
      dispatchAttemptId: 'a-1',
      shipmentId: 's-1',
      salesOrderIds: ['o-1'],
      trackingNo: '900000000001',
      handedOverAt: new Date(at),
      recordedBy,
      method: 'excel',
      kind: 'handover',
    });
    const otherNumber: ConsignmentHandoverFact = {
      ...earlier('u-1', '2026-01-05T02:59:00Z'),
      dispatchAttemptId: 'a-old',
      trackingNo: '900000000000',
    };
    const { manager } = setup(
      [target({})],
      [
        earlier('u-1', '2026-01-05T02:00:00Z'),
        earlier('u-1', '2026-01-05T02:30:00Z'),
        earlier('u-3', '2026-01-05T02:10:00Z'),
        otherNumber,
      ],
    );
    const result = await manager.record(
      { holderId: 'h', dispatchAttemptIds: ['a-1'], method: 'excel' },
      'k-4',
      actor,
      NOW,
    );
    expect(result.previouslyRecorded).toEqual([
      { dispatchAttemptId: 'a-1', recordedBy: 'u-3', handedOverAt: '2026-01-05T02:10:00.000Z' },
      { dispatchAttemptId: 'a-1', recordedBy: 'u-1', handedOverAt: '2026-01-05T02:30:00.000Z' },
    ]);
  });

  it('같은 묶음은 순서·중복과 상관없이 같은 요청으로 본다 — 통신이 끊겨 다시 보내도 같은 키로 처음 결과를 받는다', async () => {
    const { manager, calls, lockedWith } = setup([
      target({}),
      target({ shipmentId: 's-2', handoverDispatchAttemptId: 'a-2' }),
    ]);
    await manager.record(
      { holderId: 'h', dispatchAttemptIds: ['a-2', 'a-1', 'a-2'], method: 'excel' },
      ' k-3 ',
      actor,
      NOW,
    );
    expect(calls[0]).toMatchObject({
      commandType: 'consignment_waybill_handover',
      canonicalRequest: { holderId: 'h', ids: ['a-1', 'a-2'], method: 'excel', actorId: 'u-2' },
    });
    expect(lockedWith[0]).toEqual(['a-1', 'a-2']);
  });
});

describe('알린 옛 번호가 무효라고 알린 기록', () => {
  const handed = (o: Partial<ConsignmentHandoverFact>): ConsignmentHandoverFact => ({
    dispatchAttemptId: 'a-old',
    shipmentId: 's-1',
    salesOrderIds: ['o-1'],
    trackingNo: '900000000001',
    handedOverAt: new Date('2026-01-05T01:00:00Z'),
    recordedBy: 'u-1',
    method: 'excel',
    kind: 'handover',
    ...o,
  });
  const recalled = target({ handoverDispatchAttemptId: null, trackingNo: null, attention: 'no_current_number' });

  it('지금 번호가 없는 상자에서 알렸던 번호마다 무효 알림을 남긴다 — 알린 번호·방식·담당자·시각', async () => {
    const { manager, saved } = setup(
      [recalled],
      [handed({}), handed({ dispatchAttemptId: 'a-older', trackingNo: '900000000000' })],
    );
    const result = await manager.revoke({ holderId: 'h', shipmentIds: ['s-1'], method: 'phone' }, 'k-r1', actor, NOW);
    expect(result).toEqual({ revoked: 2, revokedAt: NOW.toISOString(), previouslyRevoked: [] });
    expect(saved.filter((h) => h.kind === 'revoke')).toEqual([
      expect.objectContaining({
        dispatchAttemptId: 'a-old',
        trackingNo: '900000000001',
        method: 'phone',
        recordedBy: 'u-2',
      }),
      expect.objectContaining({
        dispatchAttemptId: 'a-older',
        trackingNo: '900000000000',
        method: 'phone',
        recordedBy: 'u-2',
      }),
    ]);
  });

  it('지금 번호가 있는 상자는 무효를 알릴 상자가 아니라 아무것도 남기지 않고 거절한다', async () => {
    const { manager, saved } = setup([target({})], [handed({})]);
    await expect(
      manager.revoke({ holderId: 'h', shipmentIds: ['s-1'], method: 'phone' }, 'k-r2', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentRevocationStaleError);
    expect(saved).toHaveLength(1);
  });

  it('알린 기록이 없는 상자도 거절한다', async () => {
    const { manager } = setup([recalled]);
    await expect(
      manager.revoke({ holderId: 'h', shipmentIds: ['s-1'], method: 'phone' }, 'k-r3', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentRevocationStaleError);
  });

  it('다른 담당자가 먼저 무효를 알렸으면 새로 남기지 않고 앞선 기록을 알려 준다', async () => {
    const earlierRevoke = handed({
      kind: 'revoke',
      method: 'messenger',
      recordedBy: 'u-1',
      handedOverAt: new Date('2026-01-05T02:00:00Z'),
    });
    const { manager, saved } = setup([recalled], [handed({}), earlierRevoke]);
    const result = await manager.revoke({ holderId: 'h', shipmentIds: ['s-1'], method: 'phone' }, 'k-r4', actor, NOW);
    expect(result).toEqual({
      revoked: 0,
      revokedAt: NOW.toISOString(),
      previouslyRevoked: [
        {
          shipmentId: 's-1',
          dispatchAttemptId: 'a-old',
          recordedBy: 'u-1',
          handedOverAt: '2026-01-05T02:00:00.000Z',
          method: 'messenger',
        },
      ],
    });
    expect(saved).toHaveLength(2);
  });

  it('같은 묶음은 순서·중복과 상관없이 같은 요청으로 본다', async () => {
    const { manager, calls, lockedWith } = setup([recalled], [handed({})]);
    await manager.revoke({ holderId: 'h', shipmentIds: ['s-1', 's-1'], method: 'phone' }, 'k-r5', actor, NOW);
    expect(calls[0]).toMatchObject({
      commandType: 'consignment_waybill_revocation',
      canonicalRequest: { holderId: 'h', shipmentIds: ['s-1'], method: 'phone', actorId: 'u-2' },
    });
    expect(lockedWith[0]).toEqual(['s-1']);
  });

  it('빈 묶음은 받지 않는다', async () => {
    const { manager } = setup([]);
    await expect(
      manager.revoke({ holderId: 'h', shipmentIds: [], method: 'phone' }, 'k-r6', actor, NOW),
    ).rejects.toBeInstanceOf(ConsignmentHandoverEmptyError);
  });
});
