import { createCheckpointsForTesting } from '@app/authorization';
import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { ProductMasterVersionsController } from '../../catalog/core/products/controllers/product-master-versions.controller';
import { HeldStockPermissionGuard, bodyCarriesHeldStock } from './held-stock-permission.guard';

const HELD_BODY = { heldStock: [{ variantId: 'v', policy: { discontinuing: true }, expected: {} }] };
const ROLES = {
  editor: ['catalog.product.write'],
  matcher: ['catalog.product.write', 'order.matching.write'],
};

class Probe {
  handle(): void {}
}

function contextFor(body: unknown, user?: { roles?: unknown }) {
  const host = new ExecutionContextHost([{ body, user }, {}], Probe, Probe.prototype.handle);
  host.setType('http');

  return host;
}

describe('bodyCarriesHeldStock', () => {
  it('목록이 없거나 비었으면 아니다', () => {
    expect(bodyCarriesHeldStock(undefined)).toBe(false);
    expect(bodyCarriesHeldStock({})).toBe(false);
    expect(bodyCarriesHeldStock({ heldStock: [] })).toBe(false);
    expect(bodyCarriesHeldStock({ expectedActiveVersionId: null })).toBe(false);
  });

  it('항목이 하나라도 있으면 맞다', () => {
    expect(bodyCarriesHeldStock(HELD_BODY)).toBe(true);
  });
});

describe('HeldStockPermissionGuard', () => {
  it('재고 연결 권한이 없는 사람이 재고 연결을 함께 보내면 거절한다', () => {
    const guard = new HeldStockPermissionGuard(createCheckpointsForTesting(ROLES));

    expect(() => guard.canActivate(contextFor(HELD_BODY, { roles: ['editor'] }))).toThrow(ForbiddenException);
  });

  it('재고 연결 권한이 있으면 통과한다', () => {
    const guard = new HeldStockPermissionGuard(createCheckpointsForTesting(ROLES));

    expect(guard.canActivate(contextFor(HELD_BODY, { roles: ['matcher'] }))).toBe(true);
  });

  it('재고 연결을 보내지 않은 발행은 권한 사본이 없어도 그대로 통과한다', () => {
    const guard = new HeldStockPermissionGuard(createCheckpointsForTesting(null));

    expect(guard.canActivate(contextFor({ expectedActiveVersionId: null }, { roles: ['editor'] }))).toBe(true);
    expect(guard.canActivate(contextFor(undefined))).toBe(true);
  });

  it('발행 주소에 달려 있다', () => {
    const guards: unknown[] = Reflect.getMetadata(
      GUARDS_METADATA,
      ProductMasterVersionsController.prototype.publishVersion,
    );

    expect(guards).toContain(HeldStockPermissionGuard);
  });
});
