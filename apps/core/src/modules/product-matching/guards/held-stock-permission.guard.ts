import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { PermissionCheckpoints } from '@app/authorization';

const HELD_STOCK_DENIED = '재고 연결과 판매 방식을 함께 반영하려면 order.matching.write 권한이 필요합니다.';

export function bodyCarriesHeldStock(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('heldStock' in body)) {
    return false;
  }

  return Array.isArray(body.heldStock) && body.heldStock.length > 0;
}

@Injectable()
export class HeldStockPermissionGuard implements CanActivate {
  constructor(private readonly checkpoints: PermissionCheckpoints) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ body?: unknown; user?: { roles?: unknown } }>();

    if (!bodyCarriesHeldStock(request.body)) {
      return true;
    }

    const roles = request.user?.roles;
    const roleNames = Array.isArray(roles) ? roles.filter((role): role is string => typeof role === 'string') : [];

    if (this.checkpoints.check('catalog.publish_held_stock', { roles: roleNames }, ['order.matching.write'])) {
      return true;
    }

    throw new ForbiddenException(HELD_STOCK_DENIED);
  }
}
