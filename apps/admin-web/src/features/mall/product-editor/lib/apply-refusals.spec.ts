import { products } from '@/lib/api/domains';
import { CONFLICT_TITLE, readStartConflict } from './apply-refusals';

jest.mock('@/lib/api/domains', () => ({
  products: { versions: { listByMaster: jest.fn() } },
}));

const listByMaster = jest.mocked(products.versions.listByMaster);
const conflict = { response: { status: 409, data: { message: '거절' } } };
const version = (status: 'active' | 'draft') => ({
  id: status,
  masterId: 'master',
  version: 1,
  status,
  name: '상품',
  parentVersionId: null,
  children: [],
  createdAt: '',
  updatedAt: '',
});

describe('readStartConflict', () => {
  beforeEach(() => listByMaster.mockReset());

  it('409 이고 그 사이 판매 중인 버전이 생겼으면 먼저 반영했다는 안내를 준다', async () => {
    listByMaster.mockResolvedValue([version('active'), version('draft')]);

    expect(await readStartConflict('master', conflict)).toMatchObject({
      title: CONFLICT_TITLE,
    });
  });

  it('409 여도 판매 중인 버전이 없으면 서버 문구를 그대로 쓰게 둔다', async () => {
    listByMaster.mockResolvedValue([version('draft')]);

    expect(await readStartConflict('master', conflict)).toBeNull();
  });

  it('409 가 아니면 버전을 읽지 않는다', async () => {
    expect(
      await readStartConflict('master', { response: { status: 400 } })
    ).toBeNull();
    expect(listByMaster).not.toHaveBeenCalled();
  });

  it('버전을 읽지 못하면 서버 문구를 그대로 쓰게 둔다', async () => {
    listByMaster.mockRejectedValue(new Error('offline'));

    expect(await readStartConflict('master', conflict)).toBeNull();
  });
});
