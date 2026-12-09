import { CmsMemberService } from './cms-member.service';

describe('CmsMemberService — 현금영수증 번호', () => {
  const dto = {
    paymentCompany: '088',
    payerName: '홍길동',
    payerNumber: '900101',
    paymentNumber: '110123456789',
    phone: '01012345678',
  };

  function build() {
    const insertValues = jest.fn().mockReturnValue({ returning: jest.fn().mockResolvedValue([{ id: 'row-1' }]) });
    const setCalls: unknown[] = [];
    const where = jest.fn().mockResolvedValue(undefined);
    const tx = {
      update: jest.fn().mockReturnValue({
        set: jest.fn((v: unknown) => {
          setCalls.push(v);

          return { where };
        }),
      }),
    };
    const limit = jest.fn().mockResolvedValue([{ id: 'row-1', userId: 'u1', cmsMemberId: 'CMS1' }]);
    const db = {
      insert: jest.fn().mockReturnValue({ values: insertValues }),
      select: jest.fn().mockReturnValue({ from: () => ({ where: () => ({ limit }) }) }),
      transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
    };
    const cmsApi = {
      createMember: jest.fn().mockResolvedValue({ ok: true, data: { member: { memberId: 'CMS1' } } }),
      updateMember: jest.fn().mockResolvedValue({ ok: true, data: {} }),
    };
    const billingMethodService = { registerCmsBillingMethod: jest.fn().mockResolvedValue({ id: 'bm-1' }) };
    const service = new CmsMemberService({ db } as never, cmsApi as never, billingMethodService as never);

    return { service, cmsApi, insertValues, setCalls };
  }

  it('등록: 효성에는 receiptFlag N 만 보내고 번호는 우리 DB 에 둔다', async () => {
    const { service, cmsApi, insertValues } = build();

    await service.registerMember('u1', { ...dto, cashReceiptNumber: '01012345678' });

    expect(cmsApi.createMember).toHaveBeenCalledWith(expect.objectContaining({ receiptFlag: 'N' }));
    expect(cmsApi.createMember.mock.calls[0][0]).not.toHaveProperty('receiptNumber');
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ cashReceiptNumber: '01012345678' }));
  });

  it('등록: 번호가 없으면 null 로 둔다', async () => {
    const { service, insertValues } = build();

    await service.registerMember('u1', dto);

    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ cashReceiptNumber: null }));
  });

  it('수정: 효성에는 receiptFlag N 만 보내고 번호를 저장한다', async () => {
    const { service, cmsApi, setCalls } = build();

    await service.updateBankAccount('bm-1', 'u1', { ...dto, cashReceiptNumber: '01099998888' });

    expect(cmsApi.updateMember).toHaveBeenCalledWith('CMS1', expect.objectContaining({ receiptFlag: 'N' }));
    expect(cmsApi.updateMember.mock.calls[0][1]).not.toHaveProperty('receiptNumber');
    expect(setCalls[0]).toEqual(expect.objectContaining({ cashReceiptNumber: '01099998888' }));
  });

  it('수정: 빈 값이면 번호를 지운다', async () => {
    const { service, setCalls } = build();

    await service.updateBankAccount('bm-1', 'u1', { ...dto, cashReceiptNumber: '' });

    expect(setCalls[0]).toEqual(expect.objectContaining({ cashReceiptNumber: null }));
  });

  it('수정: 키가 없으면 번호를 건드리지 않는다', async () => {
    const { service, cmsApi, setCalls } = build();

    await service.updateBankAccount('bm-1', 'u1', dto);

    expect(cmsApi.updateMember).toHaveBeenCalledWith('CMS1', expect.objectContaining({ receiptFlag: 'N' }));
    expect(setCalls[0]).not.toHaveProperty('cashReceiptNumber');
  });
});
