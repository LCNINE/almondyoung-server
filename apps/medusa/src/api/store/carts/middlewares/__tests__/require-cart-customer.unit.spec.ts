import { requireCartCustomerMiddleware } from '../require-cart-customer';

function makeReq(cart: unknown) {
  const query = { graph: jest.fn(async () => ({ data: [{ id: 'paycol_1', cart }] })) };

  return {
    params: { id: 'paycol_1' },
    scope: { resolve: jest.fn((key: string) => (key === 'query' ? query : undefined)) },
  } as any;
}

function makeRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);

  return res;
}

describe('requireCartCustomerMiddleware', () => {
  it('고객이 없는 카트는 결제 세션을 만들지 못한다', async () => {
    const res = makeRes();
    const next = jest.fn();

    await requireCartCustomerMiddleware(makeReq({ id: 'cart_1', customer_id: null }), res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'CART_CUSTOMER_REQUIRED' }));
    expect(next).not.toHaveBeenCalled();
  });

  it('고객이 연결된 카트는 통과한다', async () => {
    const res = makeRes();
    const next = jest.fn();

    await requireCartCustomerMiddleware(makeReq({ id: 'cart_1', customer_id: 'cus_1' }), res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('카트에 연결되지 않은 결제 묶음은 건드리지 않는다', async () => {
    const res = makeRes();
    const next = jest.fn();

    await requireCartCustomerMiddleware(makeReq(undefined), res, next);

    expect(next).toHaveBeenCalled();
  });
});
