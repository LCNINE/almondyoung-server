import { validateAndTransformBody, validateAndTransformQuery } from '@medusajs/framework';
import type { MiddlewareRoute } from '@medusajs/framework/http';
import { retrieveProductQueryConfig } from '@medusajs/medusa/api/admin/products/query-config';
import { AdminGetProductParams, UpdateProduct } from '@medusajs/medusa/api/admin/products/validators';
import { WithAdditionalData } from '@medusajs/medusa/api/utils/validators';
import { z } from '@medusajs/framework/zod';

/**
 * 기본 상품 수정 본문과 같되 `options` 를 이름·값 전체로 받는다. 기본 검증기는 2.16 부터 `options` 를 거절하고
 * `option_ids` 를 받는데, id 는 워크플로가 이름으로 찾으므로 여기서는 받지 않는다.
 */
export const AdminSyncProduct = WithAdditionalData(
  UpdateProduct.omit({ options: true, option_ids: true })
    .extend({ options: z.array(z.object({ title: z.string(), values: z.array(z.string()) }).strict()).optional() })
    .strict(),
);

export const adminProductSyncRoutesMiddlewares: MiddlewareRoute[] = [
  {
    method: ['POST'],
    matcher: '/admin/product-sync/products/:id',
    // 옵션이 많은 상품은 본문이 기본 한도(100kb)를 넘는다.
    bodyParser: { sizeLimit: '2mb' },
    middlewares: [
      validateAndTransformBody(AdminSyncProduct),
      validateAndTransformQuery(AdminGetProductParams, retrieveProductQueryConfig),
    ],
  },
];
