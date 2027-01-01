import { randomUUID } from 'crypto';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { OrderEditOutcomeReader } from './order-edit-outcome.reader';

const actor = { id: randomUUID(), roles: ['master'] };
const input = { salesOrderId: randomUUID(), kind: 'recipient' as const, idempotencyKey: randomUUID() };
const amendmentId = randomUUID();
const handler = { kind: 'recipient', permission: 'fulfillment.shipment.override_recipient' };

function setup(command: unknown, amendment?: unknown) {
  const rows = [[command].filter(Boolean), [amendment].filter(Boolean)];
  const limit = jest.fn(async () => rows.shift() ?? []);
  const tx = {
    select: jest.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
  };
  const dbService = {
    currentDatabaseKey: jest.fn((): string | undefined => 'tenant-test'),
    run: (callback: (transaction: typeof tx) => unknown) => callback(tx),
  };
  const tenant = { tenantId: jest.fn(() => 'tenant-test') };
  const checkpoints = { check: jest.fn(() => true) };
  const audit = { logUserActionRequired: jest.fn(async () => undefined) };
  const reader = new OrderEditOutcomeReader(
    dbService as never,
    tenant as never,
    checkpoints as never,
    audit as never,
    [handler] as never,
  );

  return { reader, dbService, tenant, checkpoints, audit, tx };
}

describe('OrderEditOutcomeReader', () => {
  it('행이 없어도 미실행이라고 하지 않고, 감사 기록을 남긴다', async () => {
    const { reader, audit } = setup(null);

    await expect(reader.read(input, actor)).resolves.toEqual({ state: 'unknown', amendmentId: null });
    expect(audit.logUserActionRequired).toHaveBeenCalledWith(
      'order_edit.outcome_read',
      'order_edit',
      'order_edit.outcome_read',
      { userId: actor.id },
      { salesOrderId: input.salesOrderId, kind: 'recipient', state: 'unknown' },
      expect.anything(),
    );
  });

  it('명령·정정 결과가 맞을 때만 적용 또는 정산 중 상태를 낸다', async () => {
    for (const [status, state] of [
      ['applied', 'applied'],
      ['settling', 'pending'],
      ['dismissed', 'unknown'],
    ] as const) {
      const { reader } = setup(
        {
          status: 'completed',
          resourceType: 'sales_order_amendment',
          resourceId: amendmentId,
          responseSnapshot: { kind: 'recipient', amendmentId },
        },
        { id: amendmentId, status },
      );

      await expect(reader.read(input, actor)).resolves.toEqual({
        state,
        amendmentId: state === 'unknown' ? null : amendmentId,
      });
    }
  });

  it('응답의 편집 종류나 정정 ID가 다르면 결과를 공개하지 않는다', async () => {
    const { reader } = setup(
      {
        status: 'completed',
        resourceType: 'sales_order_amendment',
        resourceId: amendmentId,
        responseSnapshot: { kind: 'cancel', amendmentId },
      },
      { id: amendmentId, status: 'applied' },
    );

    await expect(reader.read(input, actor)).resolves.toEqual({ state: 'unknown', amendmentId: null });
  });

  it('테넌트·편집 권한이 없으면 DB를 읽지 않는다', async () => {
    const noTenant = setup(null);
    noTenant.tenant.tenantId.mockReturnValue('');
    await expect(noTenant.reader.read(input, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(noTenant.tx.select).not.toHaveBeenCalled();

    const wrongDatabase = setup(null);
    wrongDatabase.dbService.currentDatabaseKey.mockReturnValue('another-tenant');
    await expect(wrongDatabase.reader.read(input, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(wrongDatabase.tx.select).not.toHaveBeenCalled();

    const noPermission = setup(null);
    noPermission.checkpoints.check.mockReturnValue(false);
    await expect(noPermission.reader.read(input, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(noPermission.tx.select).not.toHaveBeenCalled();
  });

  it('DB 라우터가 없는 단일 DB 에서도 요청 테넌트를 알면 결과를 읽는다', async () => {
    const { reader, dbService } = setup(null);
    dbService.currentDatabaseKey.mockReturnValue(undefined);

    await expect(reader.read(input, actor)).resolves.toEqual({ state: 'unknown', amendmentId: null });
  });

  it('필수 감사 실패 시 상태를 반환하지 않는다', async () => {
    const { reader, audit } = setup(null);
    audit.logUserActionRequired.mockRejectedValue(new Error('audit unavailable'));

    await expect(reader.read(input, actor)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
