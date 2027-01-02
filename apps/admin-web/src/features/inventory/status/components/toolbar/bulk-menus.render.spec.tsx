/**
 * @jest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BulkMenus } from './bulk-menus';

const actions = {
  restock: jest.fn(),
  moveProducts: jest.fn(),
  moveOptions: jest.fn(),
  link: jest.fn(),
  removeProducts: jest.fn(),
  removeOptions: jest.fn(),
};

const show = (over: Partial<Parameters<typeof BulkMenus>[0]> = {}) =>
  render(
    <BulkMenus
      count={2}
      disabled={false}
      denied={{ restock: false, move: false, link: false, remove: false }}
      actions={actions}
      {...over}
    />
  );

const trigger = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(name) });
const openMenu = (name: string) => userEvent.click(trigger(name));
const items = () => screen.getAllByRole('menuitem');
const names = () => items().map((item) => item.textContent);
const offs = () =>
  items()
    .filter((item) => item.getAttribute('aria-disabled') === 'true')
    .map((item) => item.textContent);

beforeEach(() => jest.clearAllMocks());
afterEach(cleanup);

it.each([
  ['선택된 상품 설정', ['입고예정일 설정', '상품위치변경', '상품 삭제']],
  [
    '선택된 옵션 설정',
    ['옵션위치수정', '재고연동사용', '재고연동미사용', '옵션삭제'],
  ],
])('%s 메뉴의 항목이 정확하다', async (name, expected) => {
  show();
  await openMenu(name);

  expect(names()).toEqual(expected);
  expect(offs()).toEqual([]);
  expect(screen.getByText('옵션 2개 선택됨')).toBeTruthy();
});

it.each(['선택된 상품 설정', '선택된 옵션 설정'])(
  '고른 것이 없으면 %s 에 없다고 보이고 모두 꺼진다',
  async (name) => {
    show({ count: 0 });
    await openMenu(name);

    expect(screen.getByText('선택한 항목이 없어요')).toBeTruthy();
    expect(offs()).toEqual(names());
  }
);

it('목록을 못 읽었으면 메뉴가 꺼진다', () => {
  show({ disabled: true });

  expect(trigger('선택된 상품 설정').disabled).toBe(true);
  expect(trigger('선택된 옵션 설정').disabled).toBe(true);
});

it.each([
  ['restock', '선택된 상품 설정', ['입고예정일 설정']],
  ['move', '선택된 상품 설정', ['상품위치변경']],
  ['move', '선택된 옵션 설정', ['옵션위치수정']],
  ['link', '선택된 옵션 설정', ['재고연동사용', '재고연동미사용']],
  ['remove', '선택된 상품 설정', ['상품 삭제']],
  ['remove', '선택된 옵션 설정', ['옵션삭제']],
])('%s 권한이 없으면 %s 의 그 항목만 꺼진다', async (what, name, off) => {
  const denied = { restock: false, move: false, link: false, remove: false };
  show({ denied: { ...denied, [what]: true } });
  await openMenu(name);

  expect(offs()).toEqual(off);
});

it.each([
  ['선택된 상품 설정', '입고예정일 설정', actions.restock, []],
  ['선택된 상품 설정', '상품위치변경', actions.moveProducts, []],
  ['선택된 옵션 설정', '옵션위치수정', actions.moveOptions, []],
  ['선택된 옵션 설정', '재고연동사용', actions.link, ['physical']],
  ['선택된 옵션 설정', '재고연동미사용', actions.link, ['infinite']],
  ['선택된 상품 설정', '상품 삭제', actions.removeProducts, []],
  ['선택된 옵션 설정', '옵션삭제', actions.removeOptions, []],
])('%s 의 %s 를 누르면 한 번 실행한다', async (menu, item, action, args) => {
  show();
  await openMenu(menu);
  await userEvent.click(screen.getByRole('menuitem', { name: item }));

  expect(action.mock.calls).toEqual([args]);
});
