import { buildCsCaseSearchQuery } from './cs-case-search-query';

it('기간을 매쪽에 보내고 기록자·미분류·상태와 커서를 함께 보낸다', () => {
  const query = buildCsCaseSearchQuery({
    from: '2026-12-01',
    to: '2026-12-29',
    createdBy: 'operator-1',
    contactReason: 'unclassified',
    status: 'pending',
    cursor: 'next-page',
  });

  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
    from: '2026-12-01',
    to: '2026-12-29',
    limit: '50',
    createdBy: 'operator-1',
    contactReason: 'unclassified',
    status: 'pending',
    cursor: 'next-page',
  });
});

it('첫 쪽에서도 날짜를 보내고 선택하지 않은 조건은 빼둔다', () => {
  const query = buildCsCaseSearchQuery({
    from: '2026-12-01',
    to: '2026-12-29',
    createdBy: '',
    contactReason: '',
    status: '',
    cursor: null,
  });

  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
    from: '2026-12-01',
    to: '2026-12-29',
    limit: '50',
  });
});
