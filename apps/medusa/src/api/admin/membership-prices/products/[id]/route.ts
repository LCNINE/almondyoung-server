import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { syncProductMembershipPriceWorkflow } from '../../../../../workflows/membership-price/workflows';
import type { AdminMembershipPriceSyncType } from './validators';

/** 상품 하나의 상시 멤버십가를 통째로 교체한다. 빈 배열이면 이 상품의 멤버십가를 모두 뺀다. */
export async function POST(req: MedusaRequest<AdminMembershipPriceSyncType>, res: MedusaResponse) {
  const { result } = await syncProductMembershipPriceWorkflow(req.scope).run({
    input: { product_id: req.params.id, ...req.validatedBody },
  });

  return res.json(result);
}
