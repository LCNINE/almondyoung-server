import { checkpointEvaluations, createCheckpointsForTesting, PermissionCheckpoints } from '@app/authorization';
import { register } from 'prom-client';
import { FULFILLMENT_PERMISSION } from '../../../platform/auth/fulfillment-permissions';
import { FULFILLMENT_SYSTEM_ACTOR, FULFILLMENT_SYSTEM_ACTOR_ID } from '../../../platform/auth/system-actor';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { ReviseShipmentRecipientDto, SplitShipmentDto } from '../dto/shipment-planning.dto';
import { ShipmentPlanningController } from '../controllers/shipment-planning.controller';
import { canonicalFulfillmentRequestHash } from './fulfillment-command.service';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { resolveRecipientRevision, ShipmentPlanningService } from './shipment-planning.service';

function planningHarness(checkpoints: PermissionCheckpoints = createCheckpointsForTesting()) {
  const execute = jest.fn((input: { canonicalRequest: unknown }) => Promise.resolve(input.canonicalRequest));
  const service = new ShipmentPlanningService(
    {} as never,
    { execute } as never,
    {} as never,
    {} as never,
    {} as never,
    { assertV2MutationAllowed: jest.fn() } as never,
    {} as never,
    checkpoints,
    {} as never,
  );
  return { service, execute };
}

describe('ShipmentPlanningService reopen check', () => {
  beforeEach(() => register.resetMetrics());

  it('treats the fulfillment system actor as a system principal even without a permission snapshot', async () => {
    const { service } = planningHarness(createCheckpointsForTesting(null));
    expect(() =>
      service['requirePermission'](FULFILLMENT_SYSTEM_ACTOR, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN),
    ).not.toThrow();
    expect(await checkpointEvaluations('fulfillment.planning_scope', 'allow')).toBe(1);
    expect(await checkpointEvaluations('fulfillment.planning_scope', 'unavailable')).toBe(0);
  });

  it('judges a person carrying the system actor id by roles, not as the system', () => {
    const { service } = planningHarness(createCheckpointsForTesting({ admin: [] }));
    expect(() =>
      service['requirePermission'](
        { id: FULFILLMENT_SYSTEM_ACTOR_ID, roles: [] },
        FULFILLMENT_PERMISSION.SHIPMENT_REOPEN,
      ),
    ).toThrow(`Missing required scope: ${FULFILLMENT_PERMISSION.SHIPMENT_REOPEN}`);
  });

  it('denies a person without the permission', async () => {
    const { service } = planningHarness(createCheckpointsForTesting({ admin: [] }));
    expect(() =>
      service['requirePermission']({ id: 'u-1', roles: ['admin'] }, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN),
    ).toThrow(`Missing required scope: ${FULFILLMENT_PERMISSION.SHIPMENT_REOPEN}`);
    expect(await checkpointEvaluations('fulfillment.planning_scope', 'deny')).toBe(1);
  });

  it('allows a person holding the permission', async () => {
    const { service } = planningHarness(
      createCheckpointsForTesting({ logistics_manager: ['fulfillment.shipment.reopen'] }),
    );
    expect(() =>
      service['requirePermission']({ id: 'u-2', roles: ['logistics_manager'] }, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN),
    ).not.toThrow();
    expect(await checkpointEvaluations('fulfillment.planning_scope', 'allow')).toBe(1);
  });
});

describe('ShipmentPlanningService command boundary', () => {
  const actor = { id: 'operator-from-jwt', roles: ['warehouse_operator'] };
  const firstLineId = '00000000-0000-4000-8000-000000000001';
  const secondLineId = '00000000-0000-4000-8000-000000000002';

  it('normalizes split moves before hashing so client array order is immaterial', async () => {
    const first = planningHarness();
    const second = planningHarness();
    const base = { expectedManifestVersion: 1, reason: 'backorder split' };

    const firstRequest = await first.service.split(
      'shipment-1',
      {
        ...base,
        moves: [
          { shipmentLineId: secondLineId, expectedLineVersion: 1, qty: 2 },
          { shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 },
        ],
      },
      'split-key',
      actor,
    );
    const secondRequest = await second.service.split(
      'shipment-1',
      {
        ...base,
        moves: [
          { shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 },
          { shipmentLineId: secondLineId, expectedLineVersion: 1, qty: 2 },
        ],
      },
      'split-key',
      actor,
    );

    expect(canonicalFulfillmentRequestHash(firstRequest)).toBe(canonicalFulfillmentRequestHash(secondRequest));
    expect(
      // split() 의 반환에는 moves 가 없다(operationId/source/target). 해시 입력으로
      // 쓰이는 정규화 결과에서 라인 순서를 보려는 의도라 unknown 을 거쳐 좁힌다.
      (firstRequest as unknown as { moves: Array<{ shipmentLineId: string }> }).moves.map(
        (move) => move.shipmentLineId,
      ),
    ).toEqual([firstLineId, secondLineId]);
  });

  it('normalizes cancellation lines before hashing', async () => {
    const first = planningHarness();
    const second = planningHarness();
    const base = { expectedManifestVersion: 1, reason: 'cancel remainder' };
    const reverse = [
      { shipmentLineId: secondLineId, expectedLineVersion: 1, qty: 2 },
      { shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 },
    ];
    const forward = [...reverse].reverse();

    const firstRequest = await first.service.cancelOutstanding(
      'shipment-1',
      { ...base, lines: reverse },
      'cancel-key',
      actor,
      null,
    );
    const secondRequest = await second.service.cancelOutstanding(
      'shipment-1',
      { ...base, lines: forward },
      'cancel-key',
      actor,
      null,
    );

    expect(canonicalFulfillmentRequestHash(firstRequest)).toBe(canonicalFulfillmentRequestHash(secondRequest));
  });

  it('takes the operator identity from JWT and strips a forged body operator field', async () => {
    const planning = { split: jest.fn().mockResolvedValue({}) };
    const controller = new ShipmentPlanningController(planning as never);
    const pipe = createGlobalValidationPipe();
    const dto = (await pipe.transform(
      {
        expectedManifestVersion: 1,
        reason: 'split',
        operatorId: 'forged-operator',
        moves: [{ shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 }],
      },
      { type: 'body', metatype: SplitShipmentDto },
    )) as SplitShipmentDto;

    await controller.split('shipment-1', dto, 'split-key', {
      userId: 'jwt-operator',
      roles: ['warehouse_operator'],
    });

    expect(dto).not.toHaveProperty('operatorId');
    expect(planning.split).toHaveBeenCalledWith('shipment-1', dto, 'split-key', {
      id: 'jwt-operator',
      roles: ['warehouse_operator'],
    });
  });

  // 전역 ValidationPipe 는 forbidNonWhitelisted 가 꺼져 있어(whitelist 만) 선언되지 않은 필드는 400 이 아니라 벗겨진다.
  // 옛 화면이 예약 몫(targetReservedQty)을 보내도 분할은 그 값을 보지 않고 채우는 순서만 정한다.
  it('targetReservedQty 를 보내면 무시된다', async () => {
    const pipe = createGlobalValidationPipe();
    const dto = (await pipe.transform(
      {
        expectedManifestVersion: 1,
        reason: 'split',
        moves: [{ shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 2, targetReservedQty: 2 }],
      },
      { type: 'body', metatype: SplitShipmentDto },
    )) as SplitShipmentDto;

    expect(dto.moves[0]).toEqual({ shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 2 });
    expect(dto.newBoxFillsFirst).toBeUndefined();
  });

  it('newBoxFillsFirst 는 참·거짓만 받는다', async () => {
    const pipe = createGlobalValidationPipe();
    const body = (newBoxFillsFirst: unknown) => ({
      expectedManifestVersion: 1,
      reason: 'split',
      moves: [{ shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 }],
      newBoxFillsFirst,
    });

    const dto = (await pipe.transform(body(true), { type: 'body', metatype: SplitShipmentDto })) as SplitShipmentDto;
    expect(dto.newBoxFillsFirst).toBe(true);
    await expect(pipe.transform(body('yes'), { type: 'body', metatype: SplitShipmentDto })).rejects.toThrow();
  });

  it('rejects a blank reason even when called outside HTTP validation', async () => {
    const { service, execute } = planningHarness();
    await expect(
      service.split(
        'shipment-1',
        {
          expectedManifestVersion: 1,
          reason: '   ',
          moves: [{ shipmentLineId: firstLineId, expectedLineVersion: 1, qty: 1 }],
        },
        'split-key',
        actor,
      ),
    ).rejects.toThrow('reason must be a non-blank string');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('ShipmentPlanningService joins pending cancellation', () => {
  function pendingHarness() {
    const { service } = planningHarness();
    const pendingIntent = {
      kind: 'cancel_outstanding',
      shipmentId: 'shipment-1',
      expectedManifestVersion: 3,
      lines: [{ shipmentLineId: 'line-b', expectedLineVersion: 2, qty: 1 }],
      reason: 'original reason',
      csCaseId: 'original-case',
      note: 'original note',
    };
    const aggregate = {
      shipment: {
        id: 'shipment-1',
        status: 'recovery_required',
        recoveryCode: 'CANCEL_REPLAN_PENDING',
        manifestVersion: 3,
      },
      lines: [
        { id: 'line-a', lineVersion: 1, qty: 2 },
        { id: 'line-b', lineVersion: 2, qty: 3 },
      ],
      fulfillmentOrderIds: ['fo-a', 'fo-b'],
    };
    const lockOperation = jest
      .fn()
      .mockResolvedValue([
        { id: 'pending-op', type: 'cancel', status: 'pending', afterManifestSnapshot: { pendingIntent } },
      ]);
    const set = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
    const tx = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockReturnValue({ for: lockOperation }) }),
        }),
      }),
      update: jest.fn().mockReturnValue({ set }),
    };
    const execute = jest
      .fn()
      .mockImplementation(
        async (
          _input: unknown,
          handler: (trx: typeof tx, commandRequestId: string, requestHash: string) => Promise<{ response: unknown }>,
        ) => {
          const result = await handler(tx, 'command-2', 'request-hash');

          return result.response;
        },
      );
    const findPending = jest.spyOn(service, 'findPendingCancellationOperationId').mockResolvedValue('pending-op');
    const createOperation = jest.fn();
    const audit = jest.fn().mockResolvedValue(undefined);

    service['commands'].execute = execute;
    service['lockAggregate'] = jest.fn().mockResolvedValue(aggregate);
    service['createOperation'] = createOperation;
    service['audit'].logUserActionRequired = audit;

    const dto = {
      expectedManifestVersion: 3,
      reason: 'second reason',
      csCaseId: 'second-case',
      note: 'second note',
      lines: [
        { shipmentLineId: 'line-b', expectedLineVersion: 2, qty: 2 },
        { shipmentLineId: 'line-a', expectedLineVersion: 1, qty: 2 },
      ],
    };
    const cancel = () => service.cancelOutstanding('shipment-1', dto, 'second-cancel', FULFILLMENT_SYSTEM_ACTOR, null);

    return {
      service,
      aggregate,
      pendingIntent,
      dto,
      tx,
      set,
      lockOperation,
      findPending,
      createOperation,
      audit,
      cancel,
    };
  }

  it('merges new and overlapping lines into both snapshots without creating another operation', async () => {
    const h = pendingHarness();

    await expect(h.cancel()).resolves.toEqual({
      operationId: 'pending-op',
      operationStatus: 'pending',
      shipmentId: 'shipment-1',
      manifestVersion: 3,
    });

    expect(h.lockOperation).toHaveBeenCalledWith('update');
    expect(h.createOperation).not.toHaveBeenCalled();
    expect(h.tx.update.mock.calls.map(([table]) => table)).toEqual([
      wmsTables.shipmentOperations,
      wmsTables.shipmentOperationMembers,
    ]);
    expect(h.set).toHaveBeenCalledTimes(2);

    for (const [update] of h.set.mock.calls) {
      expect(update).toEqual({
        afterManifestSnapshot: {
          pendingIntent: {
            ...h.pendingIntent,
            lines: [
              { shipmentLineId: 'line-a', expectedLineVersion: 1, qty: 2 },
              { shipmentLineId: 'line-b', expectedLineVersion: 2, qty: 3 },
            ],
          },
        },
      });
    }

    expect(h.audit).toHaveBeenCalledWith(
      'shipment.cancel_outstanding.joined_pending',
      'fulfillment',
      expect.any(String),
      { userId: FULFILLMENT_SYSTEM_ACTOR_ID },
      expect.objectContaining({ operationId: 'pending-op', requestedLines: expect.any(Array) }),
      h.tx,
    );
  });

  it('rejects a merged quantity exceeding the shipment line quantity before writing', async () => {
    const h = pendingHarness();
    h.dto.lines[0].qty = 3;

    await expect(h.cancel()).rejects.toThrow('Cannot cancel 4; line line-b has 3');
    expect(h.tx.update).not.toHaveBeenCalled();
    expect(h.createOperation).not.toHaveBeenCalled();
  });

  it.each(['CONSOLIDATION_PENDING', 'CANCEL_REPLAN_PENDING'])(
    'rejects recovery %s without a joinable pending cancellation',
    async (recoveryCode) => {
      const h = pendingHarness();
      h.aggregate.shipment.recoveryCode = recoveryCode;

      if (recoveryCode === 'CANCEL_REPLAN_PENDING') {
        h.findPending.mockResolvedValue(null);
      }

      await expect(h.cancel()).rejects.toMatchObject({ response: { code: 'SHIPMENT_RECOVERY_IN_PROGRESS' } });
      expect(h.tx.update).not.toHaveBeenCalled();
      expect(h.createOperation).not.toHaveBeenCalled();
    },
  );

  it('checks the manifest version before looking for a pending cancellation', async () => {
    const h = pendingHarness();
    h.dto.expectedManifestVersion = 2;

    await expect(h.cancel()).rejects.toMatchObject({ response: { code: 'SHIPMENT_STALE_MANIFEST_VERSION' } });
    expect(h.findPending).not.toHaveBeenCalled();
  });

  it('rejects a stale requested line version before writing', async () => {
    const h = pendingHarness();
    h.dto.lines[0].expectedLineVersion = 1;

    await expect(h.cancel()).rejects.toMatchObject({ response: { code: 'SHIPMENT_LINE_STALE_VERSION' } });
    expect(h.tx.update).not.toHaveBeenCalled();
  });

  it('requires reopen permission to join a pending cancellation', async () => {
    const h = pendingHarness();

    await expect(
      h.service.cancelOutstanding('shipment-1', h.dto, 'second-cancel', { id: 'user-1', roles: [] }, null),
    ).rejects.toThrow(`Missing required scope: ${FULFILLMENT_PERMISSION.SHIPMENT_REOPEN}`);
    expect(h.tx.update).not.toHaveBeenCalled();
  });
});

describe('resolveRecipientRevision', () => {
  const RECIPIENT = {
    recipientName: '홍길동',
    phone: '010-0000-0000',
    postalCode: '01234',
    roadAddress: '서울 테스트로 1',
    detailAddress: '101동 1001호',
  };
  const current = { recipientSnapshot: RECIPIENT, manifestVersion: 3, entrancePassword: '#1234' };

  it('비번만 정정하면 recipientSnapshot 과 manifestVersion 은 패치에 없다', () => {
    const outcome = resolveRecipientRevision(current, { entrancePassword: '#9999' });

    expect(outcome.update).toEqual({ entrancePassword: '#9999' });
    expect(outcome.update.recipientSnapshot).toBeUndefined();
    expect(outcome.update).not.toHaveProperty('manifestVersion');
    expect(outcome.snapshotChanged).toBe(false);
    expect(outcome.passwordChanged).toBe(true);
  });

  it('통관부호가 실린 스냅샷도 비번만 정정하면 손대지 않는다', () => {
    // shipments.recipientSnapshot 은 salesOrder.shippingAddress 를 그대로 복사한 값이라
    // sales-order AddressDto 의 personalCustomsCode 까지 실려 있을 수 있다. fulfillment
    // AddressDto 는 그 키를 모른다 — 그래서 정정 커맨드는 "안 보내기"로 지킨다.
    const outcome = resolveRecipientRevision(
      { ...current, recipientSnapshot: { ...RECIPIENT, personalCustomsCode: 'P123456789' } },
      { entrancePassword: '#9999' },
    );

    expect(outcome.update).toEqual({ entrancePassword: '#9999' });
    expect(outcome.snapshotChanged).toBe(false);
  });

  it('7키 스냅샷 위에 6키 스냅샷을 되보내면 통관부호가 지워진 것으로 판정한다(snapshotChanged), 버전은 문이 올린다', () => {
    // 이래서 admin-web 은 비번만 고칠 때 recipientSnapshot 을 아예 보내지 않는다.
    // 서버 whitelist:true 가 personalCustomsCode 를 떨어뜨리므로 되보내기로는 못 지킨다.
    const outcome = resolveRecipientRevision(
      { ...current, recipientSnapshot: { ...RECIPIENT, personalCustomsCode: 'P123456789' } },
      { recipientSnapshot: { ...RECIPIENT }, entrancePassword: '#9999' },
    );

    // manifestVersion 은 패치가 아니라 구성 편집의 문이 reviseRecipient 를 보고 올린다
    expect(outcome.snapshotChanged).toBe(true);
    expect(outcome.update).not.toHaveProperty('manifestVersion');
  });

  it('저장된 deliveryNote 가 null 이어도 같은 스냅샷으로 본다', () => {
    // @IsOptional() 은 null 을 통과시키므로 스냅샷에 null 이 저장돼 있을 수 있다.
    // 그걸 "다른 값"으로 읽으면 주소를 안 고친 정정에서도 manifestVersion 이 오른다.
    const outcome = resolveRecipientRevision(
      { ...current, recipientSnapshot: { ...RECIPIENT, deliveryNote: null } },
      { recipientSnapshot: { ...RECIPIENT }, entrancePassword: '#9999' },
    );

    expect(outcome.update).toEqual({ entrancePassword: '#9999' });
    expect(outcome.snapshotChanged).toBe(false);
  });

  it('스냅샷이 바뀌면 snapshotChanged 로 판정한다, 버전은 문이 올린다', () => {
    const next = { ...RECIPIENT, detailAddress: '102동 1002호' };
    const outcome = resolveRecipientRevision(current, { recipientSnapshot: next });

    expect(outcome.update).toEqual({ recipientSnapshot: next });
    expect(outcome.update).not.toHaveProperty('manifestVersion');
    expect(outcome.snapshotChanged).toBe(true);
    expect(outcome.passwordChanged).toBe(false);
  });

  it('비번은 절대 recipientSnapshot 안으로 들어가지 않는다', () => {
    const next = { ...RECIPIENT, detailAddress: '102동 1002호' };
    const outcome = resolveRecipientRevision(current, { recipientSnapshot: next, entrancePassword: '#9999' });

    expect(outcome.update.recipientSnapshot).toEqual(next);
    expect(outcome.update.entrancePassword).toBe('#9999');
    expect(JSON.stringify(outcome.update.recipientSnapshot)).not.toContain('#9999');
  });

  it('같은 비번을 다시 보내면 패치가 비어 있다', () => {
    expect(resolveRecipientRevision(current, { entrancePassword: '#1234' }).update).toEqual({});
  });

  it('공백뿐인 비번은 정정으로 치지 않는다', () => {
    expect(resolveRecipientRevision(current, { entrancePassword: '   ' }).update).toEqual({});
  });

  it('아무것도 보내지 않으면 패치가 비어 있다', () => {
    const outcome = resolveRecipientRevision(current, {});
    expect(outcome.update).toEqual({});
    expect(outcome.snapshotChanged).toBe(false);
    expect(outcome.passwordChanged).toBe(false);
  });

  it('비번이 없던 shipment 에 비번을 채울 수 있다', () => {
    const outcome = resolveRecipientRevision({ ...current, entrancePassword: null }, { entrancePassword: '#9999' });
    expect(outcome.update).toEqual({ entrancePassword: '#9999' });
  });
});

/**
 * admin-web 이 비번만 고칠 때 보내는 body 를 core 가 실제로 받는지 본다. 배포와 동일한
 * 전역 파이프(whitelist:true)를 쓰므로 main.ts 가 회귀하면 여기서 걸린다.
 */
describe('ReviseShipmentRecipientDto 경계', () => {
  const pipe = createGlobalValidationPipe();
  const meta = { type: 'body' as const, metatype: ReviseShipmentRecipientDto };
  const RECIPIENT = {
    recipientName: '홍길동',
    phone: '010-0000-0000',
    postalCode: '01234',
    roadAddress: '서울 테스트로 1',
    detailAddress: '101동 1001호',
  };

  it('recipientSnapshot 없이 비번만 담긴 body 를 통과시킨다', async () => {
    const dto = (await pipe.transform(
      { expectedManifestVersion: 3, entrancePassword: '#9999', reason: '고객 요청' },
      meta,
    )) as ReviseShipmentRecipientDto;

    expect(dto.entrancePassword).toBe('#9999');
    expect(dto.recipientSnapshot).toBeUndefined();
  });

  it('whitelist 가 personalCustomsCode 를 스냅샷에서 떨어뜨린다 — 되보내기로는 통관부호를 못 지킨다', async () => {
    const dto = (await pipe.transform(
      {
        expectedManifestVersion: 3,
        reason: '주소 정정',
        recipientSnapshot: { ...RECIPIENT, personalCustomsCode: 'P123456789' },
      },
      meta,
    )) as ReviseShipmentRecipientDto;

    expect(dto.recipientSnapshot).toBeDefined();
    expect('personalCustomsCode' in (dto.recipientSnapshot ?? {})).toBe(false);
  });

  it('비번은 문자열이어야 한다', async () => {
    await expect(
      pipe.transform({ expectedManifestVersion: 3, reason: '고객 요청', entrancePassword: 1234 }, meta),
    ).rejects.toThrow();
  });
});
