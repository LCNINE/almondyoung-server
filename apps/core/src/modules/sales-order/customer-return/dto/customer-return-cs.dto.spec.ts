import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { AssignCustomerReturnDestinationDto } from './customer-return-cs.dto';

describe('AssignCustomerReturnDestinationDto', () => {
  const pipe = createGlobalValidationPipe();
  const metadata = { type: 'body' as const, metatype: AssignCustomerReturnDestinationDto };

  it('DB에 저장된 고정 형식 창고 ID도 서버의 수취 자격 검사까지 보낸다', async () => {
    const result: unknown = await pipe.transform({ warehouseId: '00000000-0000-0000-0000-000000000001' }, metadata);

    expect(result).toMatchObject({ warehouseId: '00000000-0000-0000-0000-000000000001' });
  });

  it('UUID 모양이 아니면 현장 문구로 거부한다', async () => {
    await expect(pipe.transform({ warehouseId: 'other' }, metadata)).rejects.toHaveProperty('response.message', [
      '올바른 창고를 골라 주세요.',
    ]);
  });
});
