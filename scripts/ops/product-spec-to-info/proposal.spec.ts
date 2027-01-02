import { toProposal } from './proposal';

const row = {
  master_id: 'm-1',
  version_id: 'v-1',
  name: '엠보 네일스티커',
  description: [
    '## 상세 스펙',
    '| 브랜드 | 백억언니 |',
    '| 용량/사이즈 | 1매 |',
    '| 구성 | 1EA |',
    '',
    '## 주의사항',
    '- 끝',
  ].join('\n'),
  brand: '기존브랜드',
  product_info: { capacity: '2매', productNumber: '100-1034' },
};

describe('toProposal', () => {
  it('이미 값이 있는 칸과 브랜드는 덮어쓰지 않는다', () => {
    const proposal = toProposal(row);

    if ('skip' in proposal) throw new Error(proposal.skip);
    expect(proposal.brand).toBeUndefined();
    expect(proposal.productInfo).toEqual({ capacity: '2매', productNumber: '100-1034', composition: '1EA' });
    expect(proposal.filledKeys).toEqual(['composition']);
    expect(proposal.description).toBe('## 주의사항\n- 끝');
  });

  it('브랜드가 비어 있으면 표의 브랜드로 채운다', () => {
    const proposal = toProposal({ ...row, brand: null });

    if ('skip' in proposal) throw new Error(proposal.skip);
    expect(proposal.brand).toBe('백억언니');
    expect(proposal.filledKeys[0]).toBe('brand');
  });
});
