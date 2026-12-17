import { validateAndTransformBody, validateAndTransformQuery } from '@medusajs/framework';
import type { MiddlewareRoute } from '@medusajs/framework/http';
import { retrieveProductQueryConfig } from '@medusajs/medusa/api/admin/products/query-config';
import { AdminGetProductParams, AdminUpdateProduct } from '@medusajs/medusa/api/admin/products/validators';

export const adminProductSyncRoutesMiddlewares: MiddlewareRoute[] = [
  {
    method: ['POST'],
    matcher: '/admin/product-sync/products/:id',
    // 옵션이 많은 상품은 본문이 기본 한도(100kb)를 넘는다.
    bodyParser: { sizeLimit: '2mb' },
    middlewares: [
      validateAndTransformBody(AdminUpdateProduct),
      validateAndTransformQuery(AdminGetProductParams, retrieveProductQueryConfig),
    ],
  },
];
