import { validateAndTransformBody } from '@medusajs/framework';
import type { MiddlewareRoute } from '@medusajs/framework/http';
import { AdminMembershipPriceSync } from './products/[id]/validators';

export const adminMembershipPriceRoutesMiddlewares: MiddlewareRoute[] = [
  {
    method: ['POST'],
    matcher: '/admin/membership-prices/products/:id',
    // 옵션이 수백 개인 상품은 본문이 기본 한도(100kb)에 닿는다.
    bodyParser: { sizeLimit: '2mb' },
    middlewares: [validateAndTransformBody(AdminMembershipPriceSync)],
  },
];
