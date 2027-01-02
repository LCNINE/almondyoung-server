/**
 * @jest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { MergedDataTable } from './merged-data-table';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

type Row = { id: string; name: string };

const data: Row[] = [
  { id: 'a', name: '글루' },
  { id: 'b', name: '핀셋' },
];

const names = (rowLabel?: (row: Row) => string) => {
  render(
    <MergedDataTable<Row>
      data={data}
      columns={[{ key: 'name', label: '이름' }]}
      rowKey="id"
      groupKey="id"
      selectable
      selectedRowKeys={new Set()}
      onSelectedRowKeysChange={jest.fn()}
      isRowSelectable={(row) => row.id === 'a'}
      unselectableLabel={() => '취소할 수 없어요'}
      rowLabel={rowLabel}
    />
  );

  return screen
    .getAllByRole('checkbox')
    .slice(1)
    .map((box) => box.getAttribute('aria-label'));
};

describe('줄 체크박스 이름', () => {
  afterEach(cleanup);

  it('줄 이름을 안 넘기면 전과 같다', () => {
    expect(names()).toEqual(['행 선택', '취소할 수 없어요']);
  });

  it('줄 이름을 넘기면 이름과 못 고르는 까닭을 함께 읽는다', () => {
    expect(names((row) => row.name)).toEqual([
      '글루 선택',
      '핀셋 선택, 취소할 수 없어요',
    ]);
  });
});
