import { refetchEntity, type AuthenticatedMedusaRequest, type MedusaResponse } from '@medusajs/framework/http';
import type { AdditionalData, HttpTypes } from '@medusajs/framework/types';
import { MedusaError } from '@medusajs/framework/utils';
import { remapKeysForProduct, remapProductResponse } from '@medusajs/medusa/api/admin/products/helpers';
import { syncProductWorkflow, type SyncProductUpdate } from '../../../../../workflows/product-sync/sync-product';

/**
 * channel-adapter 가 기존 상품을 옵션·variant·가격까지 한 번에 고치는 라우트. 요청·응답은 POST /admin/products/:id 와 같다.
 * 따로 둔 이유: Medusa 2.16 부터 기본 라우트가 `options` 를 400 으로 거절한다(#1215). 여기서는 `options` 를 이름·값으로 받는다.
 */
export async function POST(
  req: AuthenticatedMedusaRequest<SyncProductUpdate & AdditionalData, HttpTypes.SelectParams>,
  res: MedusaResponse<HttpTypes.AdminProductResponse>,
) {
  const { additional_data, ...update } = req.validatedBody;
  const { id } = req.params;

  // 404 본문의 type: not_found 로 adapter 가 «지워진 상품»과 «이 라우트가 없는 Medusa»를 가른다
  const existing = await refetchEntity({ entity: 'product', idOrFilter: id, scope: req.scope, fields: ['id'] });
  if (!existing) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Product with id "${id}" not found`);

  await syncProductWorkflow(req.scope).run({ input: { id, update, additional_data } });

  const product = await refetchEntity({
    entity: 'product',
    idOrFilter: id,
    scope: req.scope,
    fields: remapKeysForProduct(req.queryConfig.fields ?? []),
  });
  return res.json({ product: remapProductResponse(product) });
}
