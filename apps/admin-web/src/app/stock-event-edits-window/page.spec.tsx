import StockEventEditsWindowPage, { generateMetadata } from './page';

jest.mock('@/components/layout/route-guard', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/features/inventory/status/components/event-edits', () => ({
  StockEventEdits: () => null,
}));

it.each([
  ['edit', 'edit', '수정된 입출고목록'],
  ['delete', 'delete', '삭제된 입출고목록'],
  [undefined, 'edit', '수정된 입출고목록'],
  ['unknown', 'edit', '수정된 입출고목록'],
  [['delete', 'edit'], 'edit', '수정된 입출고목록'],
])('주소의 kind 가 %p 이면 %s 목록을 연다', async (kind, shown, title) => {
  const searchParams = Promise.resolve({ kind });
  const page = await StockEventEditsWindowPage({ searchParams });

  expect(page.props.screen).toBe('/stock-event-edits-window');
  expect(page.props.children.props.kind).toBe(shown);
  expect(await generateMetadata({ searchParams })).toEqual({ title });
});
