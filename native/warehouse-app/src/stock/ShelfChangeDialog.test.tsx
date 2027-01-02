import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { useWarehouse } from '../app/warehouse-context';
import { StationShell } from '../station/StationShell';
import { ApiError, ConflictError, NetworkError } from '../core/data/httpClient';
import {
  createOperationStore,
  type OperationStore,
} from '../core/operations/operationStore';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
  type Reply,
} from './__fixtures__/renderStock';
import type { ShelfChangeBody } from './usualShelf';

const PATH = '/movement/usual-shelf';
const SHELVES = ['Z-02-09', 'B-01-03', 'A-04-02'];
const idOf = (code: string) => `loc-${code}`;

const isChange = (body: unknown): body is ShelfChangeBody =>
  !!body && typeof body === 'object' && 'moves' in body;

interface Place {
  code: string;
  quantity: number;
  state?: string;
}

const START: Place[] = [
  { code: 'A-04-02', quantity: 120 },
  { code: 'B-01-03', quantity: 1200 },
  { code: 'INBOUND', quantity: 5 },
  { code: 'C-09-09', quantity: 0 },
  { code: 'D-01-01', quantity: 7, state: 'DEFECTIVE' },
];

function server(over: { usual?: string | null; places?: Place[] } = {}) {
  const state = {
    usual: over.usual === undefined ? 'A-04-02' : over.usual,
    places: over.places ?? START,
    operate: true,
    createShelf: false,
    before: (_call: Call): unknown => undefined,
  };

  const reply: Reply = async (call) => {
    const at = { usual: state.usual, places: state.places };
    const early = await state.before(call);

    if (early !== undefined) return early;
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group({ skus: [sku()] })]);
    if (call.path === '/inventory/skus/sku-1')
      return { id: 'sku-1', code: 'C-1', name: '화이트', barcodes: [] };
    if (call.path === '/inventory/work-context')
      return {
        permissions: {
          inboundShipmentOperate: state.operate,
          createShelf: state.createShelf,
        },
      };
    if (call.path.startsWith('/inventory/stocks/sku/'))
      return {
        summary: null,
        details: at.places.map((p) => ({
          locationId: idOf(p.code),
          locationCode: p.code,
          stockState: p.state ?? 'ON_HAND',
          quantity: p.quantity,
        })),
        usualShelfId: at.usual && idOf(at.usual),
        usualShelfCode: at.usual,
        canRememberUsual: at.usual === null,
      };
    if (call.path.includes('isSystem=true'))
      return {
        items: [
          {
            id: idOf('INBOUND'),
            code: 'INBOUND',
            displayName: '입고 기본존',
            systemRole: 'inbound_default',
          },
        ],
        total: 1,
      };
    if (/^\/locations\/warehouses\/[^/]+\?/.test(call.path)) {
      const term =
        new URLSearchParams(call.path.split('?')[1]).get('search') ?? '';
      const items = SHELVES.filter((c) => c.includes(term)).map((code) => ({
        id: idOf(code),
        code,
      }));

      return { items, total: items.length };
    }
    if (call.path === PATH) {
      const { body } = call;

      if (!isChange(body)) throw new Error('본문이 선반 변경이 아니에요');

      return {
        changed: idOf(state.usual ?? '') !== body.toLocationId,
        movedQuantity: body.moves.reduce((t, m) => t + m.quantity, 0),
        toCode: body.toLocationId.replace('loc-', ''),
      };
    }

    return {};
  };

  return { state, reply };
}

const sent = (calls: Call[]) => calls.filter((c) => c.path === PATH);
const settle = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 30)));
const permissions = { inboundShipmentOperate: true };

async function openEdit(
  reply: Reply,
  opts: Parameters<typeof renderStock>[1] = {}
) {
  const view = renderStock(reply, opts);
  fireEvent.click(await screen.findByRole('button', { name: '수정' }));
  const edit = await screen.findByRole('dialog', { name: '옵션 수정' });
  await waitFor(() =>
    expect(within(edit).getByLabelText('옵션명')).toHaveValue('화이트')
  );

  return { ...view, edit };
}

const openChange = async (edit: HTMLElement) => {
  const button = await within(edit).findByRole('button', {
    name: /^정해진 선반 .*바꾸기$/,
  });
  act(() => button.focus());
  fireEvent.click(button);
  const box = await screen.findByRole('dialog', { name: '선반 변경' });
  const input = within(box).getByRole('combobox', { name: '새 선반' });

  return { box, input };
};

async function open(
  over: Parameters<typeof server>[0] = {},
  opts: Parameters<typeof renderStock>[1] = {}
) {
  const { state, reply } = server(over);
  const view = await openEdit(reply, opts);
  const { box, input } = await openChange(view.edit);
  await waitFor(() => expect(input).toBeEnabled());

  return { ...view, state, box, input };
}

const press = (box: HTMLElement) =>
  fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));
const type = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const rows = (box: HTMLElement) =>
  within(within(box).getByRole('table', { name: '지금 있는 물건' }))
    .getAllByRole('row')
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    );

/** 적고 Enter 로 고른다 */
const pick = async (box: HTMLElement, input: HTMLElement, code: string) => {
  type(input, code);
  fireEvent.keyDown(input, { key: 'Enter' });
  await within(box).findByText(/정할 선반이에요|정해진 선반이에요/);
};

describe('옵션 수정 창의 정해진 선반', () => {
  it('정해진 선반을 단추로 보이고, 등록되지 않은 글자만 있으면 없음이다', async () => {
    const { reply } = server();
    const { edit } = await openEdit(reply);
    expect(
      await within(edit).findByRole('button', {
        name: '정해진 선반 A-04-02, 눌러서 바꾸기',
      })
    ).toHaveTextContent('A-04-02');
    cleanup();

    const none = server({ usual: null });
    none.state.before = (call) =>
      call.path.startsWith('/inventory/stocks/sku/')
        ? {
            summary: null,
            details: [],
            usualShelfId: null,
            usualShelfCode: 'OLD-7',
          }
        : undefined;
    const second = await openEdit(none.reply);
    expect(
      await within(second.edit).findByRole('button', {
        name: '정해진 선반 없음, 눌러서 바꾸기',
      })
    ).toBeInTheDocument();
  });

  it('권한이 없으면 단추 없이 글자로 보이고 내역은 볼 수 있다', async () => {
    const { state, reply } = server();
    state.operate = false;
    const { edit } = await openEdit(reply);

    expect(await within(edit).findByText('A-04-02')).toBeInTheDocument();
    await settle();
    expect(within(edit).queryByRole('button', { name: /바꾸기/ })).toBeNull();
    expect(
      within(edit).getByRole('button', { name: '선반 내역' })
    ).toBeEnabled();
  });

  it('읽지 못하면 없음이라고 하지 않는다', async () => {
    const { state, reply } = server();
    state.before = (call) => {
      if (call.path.startsWith('/inventory/stocks/sku/'))
        throw new Error('down');
    };
    const { edit } = await openEdit(reply);

    expect(await within(edit).findByText('읽지 못했어요')).toBeInTheDocument();
    expect(within(edit).queryByText('없음')).toBeNull();
  });
});

describe('선반 변경 창', () => {
  it('선반별 정상 재고를 보이고 시스템 자리는 적치에서 넣으라고 한다', async () => {
    const { box, input } = await open();

    expect(
      within(box).getByText('정해진 선반을 새 선반으로 바꿔요')
    ).toBeInTheDocument();
    expect(
      within(box).getByText('다음부터 입고할 때 새 선반이 미리 채워져요')
    ).toBeInTheDocument();
    expect(input).toHaveAttribute('placeholder', '예: A-01-02');
    await waitFor(() => expect(input).toHaveFocus());
    expect(
      within(box).getByRole('checkbox', {
        name: '지금 있는 물건도 새 선반으로 옮기기',
      })
    ).toBeChecked();
    expect(rows(box)).toEqual([
      ['A-04-02', '120 개', '120 개'],
      ['B-01-03', '1,200 개', '1,200 개'],
      ['입고존', '5 개', '적치에서 넣어요'],
    ]);
  });

  it('누르면 후보와 안내를 보이고, 고른 선반이 어떤 선반인지 알려 준다', async () => {
    const { box, input } = await open();

    fireEvent.click(input);
    expect(
      await within(box).findByText('선반 바코드를 찍거나 번호를 적어 주세요')
    ).toBeInTheDocument();

    await pick(box, input, 'A-04-02');
    expect(within(box).getByText('지금 정해진 선반이에요')).toBeInTheDocument();

    await pick(box, input, 'Z-02-09');
    expect(
      await within(box).findByText('새로 정할 선반이에요')
    ).toBeInTheDocument();
  });

  it('물건까지 옮기고 창을 닫은 뒤 알리며, 적던 옵션명은 남는다', async () => {
    const { state, reply } = server();
    const { calls, edit } = await openEdit(reply);
    type(within(edit).getByLabelText('옵션명'), '새 이름');
    await openChange(edit);
    act(() => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(screen.queryByRole('dialog', { name: '선반 변경' })).toBeNull();
    expect(within(edit).getByLabelText('옵션명')).toHaveValue('새 이름');

    const { box, input } = await openChange(edit);
    await waitFor(() => expect(input).toBeEnabled());
    await pick(box, input, 'Z-02-09');
    state.before = async (call) => {
      if (call.path !== PATH) return undefined;

      state.usual = 'Z-02-09';

      return { changed: true, movedQuantity: 1320, toCode: 'Z-02-09' };
    };
    press(box);

    expect(
      await screen.findByText(
        '화이트 정해진 선반 변경 → Z-02-09 · 1,320개 옮김'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '선반 변경' })).toBeNull();
    expect(within(edit).getByLabelText('옵션명')).toHaveValue('새 이름');
    expect(
      await within(edit).findByRole('button', {
        name: '정해진 선반 Z-02-09, 눌러서 바꾸기',
      })
    ).toHaveFocus();
    expect(sent(calls)).toHaveLength(1);
    expect(sent(calls)[0]).toMatchObject({
      method: 'POST',
      body: {
        skuId: 'sku-1',
        warehouseId: 'w-1',
        toLocationId: 'loc-Z-02-09',
        moves: [
          { fromLocationId: 'loc-A-04-02', quantity: 120 },
          { fromLocationId: 'loc-B-01-03', quantity: 1200 },
        ],
        contractVersion: 2,
        idempotencyKey: sent(calls)[0].idempotencyKey,
      },
    });
  });

  it('성공하면 목록과 상품과 인쇄대기를 다시 읽는다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    press(box);
    await screen.findByText(/정해진 선반 변경 →/);
    const after = () => calls.slice(calls.findIndex((c) => c.path === PATH));

    for (const path of [
      '/inventory/stocks/summary/by-group',
      '/inventory/skus/sku-1',
      '/inventory/label-queue?',
      '/inventory/stocks/sku/',
    ])
      await waitFor(() =>
        expect(
          after().filter((c) => c.path.startsWith(path)).length
        ).toBeGreaterThan(0)
      );
  });

  it('이미 정해진 선반으로 물건만 옮기면 옮긴 것만 알린다', async () => {
    const { box, input } = await open();
    await pick(box, input, 'A-04-02');
    press(box);

    expect(
      await screen.findByText('화이트 1,200개 → A-04-02')
    ).toBeInTheDocument();
  });

  it('체크를 끄면 물건은 두고 정해진 선반만 바꾼다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    fireEvent.click(within(box).getByRole('checkbox'));
    expect(rows(box).map((r) => r[2])).toEqual(['-', '-', '적치에서 넣어요']);
    press(box);

    expect(
      await screen.findByText('화이트 정해진 선반 변경 → Z-02-09')
    ).toBeInTheDocument();
    expect(sent(calls)[0].body).toMatchObject({ moves: [] });
  });

  it('새 선반에 이미 있는 물건은 옮기지 않는다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'B-01-03');
    expect(rows(box)[1]).toEqual(['B-01-03', '1,200 개', '-']);
    press(box);

    await screen.findByText('화이트 정해진 선반 변경 → B-01-03 · 120개 옮김');
    expect(sent(calls)[0].body).toMatchObject({
      moves: [{ fromLocationId: 'loc-A-04-02', quantity: 120 }],
    });
  });

  it('재고가 없으면 체크를 숨기고 정해진 선반만 바꾼다고 한다', async () => {
    const { calls, box, input } = await open({ usual: null, places: [] });

    expect(within(box).getByText('없음')).toBeInTheDocument();
    expect(within(box).queryByRole('checkbox')).toBeNull();
    expect(
      within(box).getByText('재고가 없어서 정해진 선반만 바꿔요')
    ).toBeInTheDocument();
    await pick(box, input, 'Z-02-09');
    press(box);
    await screen.findByText('화이트 정해진 선반 변경 → Z-02-09');
    expect(sent(calls)[0].body).toMatchObject({ moves: [] });
  });

  it('비었거나 없는 선반이거나 바꿀 것이 없으면 보내지 않고 알린다', async () => {
    const { calls, box, input } = await open({
      places: [{ code: 'A-04-02', quantity: 3 }],
    });

    press(box);
    expect(within(box).getByRole('alert')).toHaveTextContent(
      '새 선반을 넣어 주세요'
    );
    expect(input).toBeInvalid();

    type(input, 'x-99-99');
    press(box);
    expect(
      await within(box).findByText('없는 선반이에요 X-99-99')
    ).toBeInTheDocument();
    await waitFor(() => expect(input).toBeEnabled());

    type(input, 'A-04-02');
    press(box);
    expect(
      await within(box).findByText('이미 정해진 선반이에요')
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);
  });

  it('Enter 로 고르기만 하면 바뀌지 않고, 고른 뒤 목록이 닫힌 채 누른 Enter 로 바꾼다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    await settle();
    expect(sent(calls)).toEqual([]);

    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(sent(calls)).toEqual([]);

    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText(/정해진 선반 변경 → Z-02-09/);
    expect(sent(calls)).toHaveLength(1);
  });

  it('없는 번호는 Enter 만으로 만들지 않는다', async () => {
    const { reply, state } = server();
    state.createShelf = true;
    const { calls, edit } = await openEdit(reply);
    const { box, input } = await openChange(edit);
    await waitFor(() => expect(input).toBeEnabled());

    type(input, 'X-99-99');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(
      await within(box).findByText('없는 선반이에요 X-99-99')
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('Esc 는 목록, 선반 변경 창, 옵션 수정 창 차례로 닫는다', async () => {
    const { edit, box, input } = await open();
    const esc = () =>
      act(() => void fireEvent.keyDown(window, { key: 'Escape' }));
    fireEvent.click(input);
    await within(box).findByText('선반 바코드를 찍거나 번호를 적어 주세요');
    expect(edit.closest('[inert]')).not.toBeNull();

    esc();
    expect(box).toBeInTheDocument();
    expect(
      within(box).queryByText('선반 바코드를 찍거나 번호를 적어 주세요')
    ).toBeNull();
    esc();
    expect(screen.queryByRole('dialog', { name: '선반 변경' })).toBeNull();
    expect(edit).toBeInTheDocument();
    expect(edit.closest('[inert]')).toBeNull();
    esc();
    expect(screen.queryByRole('dialog', { name: '옵션 수정' })).toBeNull();
  });

  it('칸 밖에서 찍은 선반은 쓰지 않고 다시 찍게 한다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    act(() => within(box).getByRole('button', { name: '변경하기' }).focus());
    await userEvent.setup().keyboard('B-01-03{Enter}');

    expect(
      await within(box).findByText('선반을 다시 찍어 주세요')
    ).toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Z-02-09');
    expect(sent(calls)).toEqual([]);
  });
});

describe('창 밖을 막기', () => {
  it('세 창이 떠 있는 동안 뒤쪽 메뉴와 창고 고르기와 목록이 막히고, 닫으면 풀린다', async () => {
    const { reply } = server();
    renderStock(reply, { shell: <StationShell sink={null} /> });
    const button = await screen.findByRole('button', { name: '수정' });
    const behind = [
      button,
      screen.getByRole('navigation', { name: '재고관리 메뉴' }),
      screen.getByRole('button', { name: '창고 바꾸기' }),
      screen.getByRole('navigation', { name: '작업' }),
    ];
    const isHeld = () => behind.map((el) => el.closest('[inert]') !== null);
    const held = behind.map(() => true);
    act(() => button.focus());
    fireEvent.click(button);
    const edit = await screen.findByRole('dialog', { name: '옵션 수정' });
    expect(isHeld()).toEqual(held);
    expect(edit.closest('[inert]')).toBeNull();

    const { box } = await openChange(edit);
    expect(isHeld()).toEqual(held);
    expect(box.closest('[inert]')).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));

    fireEvent.click(within(edit).getByRole('button', { name: '선반 내역' }));
    const history = await screen.findByRole('dialog', { name: '선반 내역' });
    expect(isHeld()).toEqual(held);
    expect(history.closest('[inert]')).toBeNull();
    expect(history).toContainElement(
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    );

    fireEvent.click(within(history).getByRole('button', { name: '닫기' }));
    fireEvent.click(within(edit).getByRole('button', { name: '닫기' }));
    expect(isHeld()).toEqual(held.map(() => false));
    expect(button).toHaveFocus();
  });

  it('작업 창고가 창을 연 때와 달라졌으면 보내지 않는다', async () => {
    let change = () => {};
    const Take = () => {
      const { setWarehouse } = useWarehouse();
      change = () => setWarehouse({ id: 'w-2', name: '둘째 창고' });

      return null;
    };
    const { calls, box, input } = await open({}, { beside: <Take /> });
    await pick(box, input, 'Z-02-09');
    act(() => change());
    press(box);

    expect(
      await within(box).findByText(
        '작업 창고나 상품이 바뀌어 보내지 않았어요. 창을 닫고 다시 열어 주세요'
      )
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);
  });

  it('끊긴 바코드 끝의 Enter 로는 바꾸지 않고, 사람이 누른 Space 로는 바꾼다', async () => {
    const { calls, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    act(() => within(box).getByRole('button', { name: '변경하기' }).focus());
    const user = userEvent.setup();
    await user.keyboard('B-01-0');
    await act(() => new Promise<void>((done) => setTimeout(done, 80)));
    await user.keyboard('3{Enter}');
    await settle();
    expect(sent(calls)).toEqual([]);

    await user.keyboard(' ');
    await screen.findByText(/정해진 선반 변경 → Z-02-09/);
  });
});

describe('보내기 직전 확인', () => {
  it('목록의 후보도 표와 같은 새 재고를 쓴다', async () => {
    const { state, reply } = server();
    const { edit } = await openEdit(reply, {
      queryClient: new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
      }),
    });
    await within(edit).findByText('A-04-02');
    state.places = [
      { code: 'A-04-02', quantity: 90 },
      { code: 'Z-02-09', quantity: 7 },
      { code: 'INBOUND', quantity: 5 },
    ];
    const { box, input } = await openChange(edit);
    await waitFor(() => expect(rows(box)).toHaveLength(3));
    fireEvent.click(input);
    await settle();

    expect(
      within(box)
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['A-04-02정해진 선반', 'Z-02-09지금 7개 있음']);
  });

  it('옮길 자리가 200곳을 넘으면 보내지 않고 알린다', async () => {
    const { calls, box, input } = await open({
      places: Array.from({ length: 201 }, (_, i) => ({
        code: `Q-${i}`,
        quantity: 1,
      })),
    });
    await pick(box, input, 'Z-02-09');
    press(box);

    expect(
      await within(box).findByText(
        '한 번에 200곳까지 옮길 수 있어요. 지금은 201곳이라 보내지 않았어요'
      )
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);
  });

  it('연 뒤 수량이 바뀌었으면 보내지 않고 바뀐 수량을 보이며, 다시 누르면 그 수량으로 보낸다', async () => {
    const { calls, state, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    state.places = [{ code: 'A-04-02', quantity: 90 }];
    press(box);

    expect(
      await within(box).findByText(
        '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요'
      )
    ).toBeInTheDocument();
    expect(rows(box)).toEqual([['A-04-02', '90 개', '90 개']]);
    expect(sent(calls)).toEqual([]);

    press(box);
    await screen.findByText(/90개 옮김/);
    expect(sent(calls)[0].body).toMatchObject({
      moves: [{ fromLocationId: 'loc-A-04-02', quantity: 90 }],
    });
  });

  it('연 뒤 정해진 선반이 바뀌었으면 보내지 않고 바뀐 선반을 보인다', async () => {
    const { calls, state, box, input } = await open();
    await pick(box, input, 'Z-02-09');
    state.usual = 'B-01-03';
    press(box);

    expect(
      await within(box).findByText(
        '정해진 선반이 바뀌었어요. 확인하고 다시 눌러 주세요'
      )
    ).toBeInTheDocument();
    expect(
      within(box).getByText('B-01-03', { selector: '.wval' })
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);
  });

  it('읽지 못하면 막고, 처음부터 못 읽었으면 다시 읽을 수 있다', async () => {
    const { reply, state } = server();
    let down = false;
    state.before = (call) => {
      if (down && call.path.startsWith('/inventory/stocks/sku/'))
        throw new NetworkError('끊김');
    };
    const { calls, edit } = await openEdit(reply);
    await within(edit).findByText('A-04-02');
    down = true;
    const { box, input } = await openChange(edit);
    const again = await within(box).findByRole('button', { name: '다시 읽기' });
    expect(within(box).queryByText('없음')).toBeNull();
    expect(
      within(box).getByRole('button', { name: '변경하기' })
    ).toBeDisabled();

    down = false;
    fireEvent.click(again);
    await waitFor(() => expect(input).toBeEnabled());
    await pick(box, input, 'Z-02-09');
    down = true;
    press(box);
    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '서버에 연결하지 못했어요'
    );
    expect(sent(calls)).toEqual([]);
  });

  it('창을 열기 전에 떠난 읽기가 늦게 와도 새로 읽은 것으로 치지 않는다', async () => {
    const { reply, state } = server();
    let release = () => {};
    const slow = new Promise<void>((done) => {
      release = done;
    });
    let reads = 0;
    state.before = (call) => {
      if (!call.path.startsWith('/inventory/stocks/sku/')) return undefined;

      reads += 1;

      return reads === 1 ? slow.then(() => undefined) : undefined;
    };
    const { edit } = await openEdit(reply);
    await waitFor(() => expect(reads).toBe(1));
    state.usual = 'B-01-03';
    state.places = [{ code: 'B-01-03', quantity: 9 }];
    const { box } = await openChange(edit);

    await waitFor(() =>
      expect(rows(box)[0]).toEqual(['B-01-03', '9 개', '9 개'])
    );
    release();
    await settle();
    expect(rows(box)).toEqual([['B-01-03', '9 개', '9 개']]);
  });
});

describe('거절', () => {
  it.each([
    [
      new ApiError(
        'POST → 400',
        400,
        'Bad Request',
        undefined,
        undefined,
        undefined,
        'insufficient quantity at from location'
      ),
      '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요',
    ],
    [
      new ConflictError('다른 창고에 정해진 선반이 있어요', 'Conflict'),
      '다른 창고에 정해진 선반이 있어요',
    ],
    [
      new ConflictError(
        '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요',
        'CONFLICT'
      ),
      '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요',
    ],
    [new ApiError('POST → 404', 404, 'Not Found'), '상품을 찾을 수 없어요'],
    [
      new ApiError(
        'POST → 400',
        400,
        'Bad Request',
        undefined,
        undefined,
        undefined,
        'moves must contain no more than 200 elements'
      ),
      '요청이 올바르지 않아요.',
    ],
  ])(
    '영어를 보이지 않고 알리고, 재고를 다시 읽은 뒤 새 키로 보낸다 (%#)',
    async (error, text) => {
      const { calls, state, box, input } = await open(
        {},
        { store: createOperationStore(crypto.randomUUID()), permissions }
      );
      let fail = true;
      state.before = (call) => {
        if (call.path !== PATH || !fail) return undefined;

        state.places = [{ code: 'A-04-02', quantity: 77 }];
        throw error;
      };
      await pick(box, input, 'Z-02-09');
      press(box);

      expect(await within(box).findByText(text)).toBeInTheDocument();
      await waitFor(() =>
        expect(rows(box)).toEqual([['A-04-02', '77 개', '77 개']])
      );

      fail = false;
      await waitFor(() =>
        expect(
          within(box).getByRole('button', { name: '변경하기' })
        ).toBeEnabled()
      );
      press(box);
      await screen.findByText(/77개 옮김/);
      const [first, second] = sent(calls);
      expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    }
  );
});

describe('결과를 모를 때', () => {
  const lost = async (store: OperationStore) => {
    const net = { down: true };
    const view = await open({}, { store, permissions });
    view.state.before = (call) => {
      if (call.path === PATH && net.down) throw new NetworkError('끊김');

      return undefined;
    };
    await pick(view.box, view.input, 'Z-02-09');
    press(view.box);
    await within(view.box).findByText(/결과를 아직 확인하지 못했어요/);
    // 자동으로 다시 보내는 중에 누르면 이미 실패한 마지막 요청의 결과를 받을 수 있다.
    await waitFor(async () =>
      expect(await store.pending('worker')).toMatchObject([
        { attempts: 4, leaseExpiresAt: 0 },
      ])
    );

    return { ...view, net };
  };

  const isOneWork = (calls: Call[]) => {
    const all = sent(calls);
    expect(all.length).toBeGreaterThan(1);
    expect(new Set(all.map((c) => c.idempotencyKey)).size).toBe(1);
    expect(new Set(all.map((c) => JSON.stringify(c.body))).size).toBe(1);
  };

  it('같은 키와 본문으로 다시 확인하고, 그 전에는 새로 보내지 않는다', async () => {
    const { calls, box, net } = await lost(
      createOperationStore(crypto.randomUUID())
    );
    expect(
      within(box).getByRole('button', { name: '변경하기' })
    ).toBeDisabled();

    net.down = false;
    fireEvent.click(within(box).getByRole('button', { name: '다시 확인' }));
    await screen.findByText('화이트 정해진 선반 변경 → Z-02-09 · 1,320개 옮김');
    isOneWork(calls);
  });

  it('저장소가 없어도 같은 키와 본문으로 다시 확인한다', async () => {
    const { calls, state, box, input } = await open();
    let down = true;
    state.before = (call) => {
      if (call.path === PATH && down) throw new NetworkError('끊김');

      return undefined;
    };
    await pick(box, input, 'Z-02-09');
    press(box);
    const again = await within(box).findByRole('button', { name: '다시 확인' });
    down = false;
    fireEvent.click(again);
    await screen.findByText(/정해진 선반 변경 → Z-02-09/);
    isOneWork(calls);
  });

  it('창을 닫았다 열어도 다시 확인할 수 있다', async () => {
    const { calls, edit, box, net } = await lost(
      createOperationStore(crypto.randomUUID())
    );
    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));
    const { box: next } = await openChange(edit);
    const again = await within(next).findByRole('button', {
      name: '다시 확인',
    });
    net.down = false;
    fireEvent.click(again);

    await screen.findByText('화이트 정해진 선반 변경 → Z-02-09 · 1,320개 옮김');
    isOneWork(calls);
  });

  const isBlocked = /앞서 한 선반 변경의 결과를 아직 몰라 입고하지 않았어요/;

  const RECEIVED = {
    id: 'r',
    lines: [{ id: 'l', skuId: 'sku-1', quantity: 7 }],
  };

  /** 앱을 껐다 켠 것처럼 저장된 작업만 남기고 다시 띄운다 */
  const restart = async (skuId = 'sku-1', createdAt = Date.now()) => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'worker',
      resource: 'x',
      method: 'POST',
      path: PATH,
      bodyJson: JSON.stringify({
        skuId,
        warehouseId: 'w-1',
        toLocationId: 'loc-Z-02-09',
        moves: [],
        contractVersion: 2,
        idempotencyKey: 'old',
      }),
      createdAt,
      summary: '화이트 → Z-02-09',
    });
    await store.finish('old', 'uncertain');
    const { state, reply } = server();
    state.before = (call) => {
      if (call.path === PATH) {
        state.usual = 'Z-02-09';

        return { changed: true, movedQuantity: 0, toCode: 'Z-02-09' };
      }
      if (call.path === '/inbound/simple') return RECEIVED;

      return undefined;
    };

    return { state, reply, opts: { store, permissions, boundary: true } };
  };

  it('앱을 다시 켜도 그 상품의 창에서 다시 확인할 수 있다', async () => {
    const { reply, opts } = await restart();
    const { calls, edit } = await openEdit(reply, opts);
    const { box } = await openChange(edit);
    expect(
      await within(box).findByText(
        '화이트 → Z-02-09 선반 변경 결과를 아직 확인하지 못했어요'
      )
    ).toBeInTheDocument();
    fireEvent.click(within(box).getByRole('button', { name: '다시 확인' }));
    await screen.findByText('화이트 정해진 선반 변경 → Z-02-09');
    expect(sent(calls).map((c) => c.idempotencyKey)).toEqual(['old']);
  });

  it('다시 확인한 변경이 거절됐으면 서버가 알려 준 까닭을 보인다', async () => {
    const { state, reply, opts } = await restart();
    const { edit } = await openEdit(reply, opts);
    const { box } = await openChange(edit);
    state.before = (call) => {
      if (call.path === PATH)
        throw new ConflictError('다른 창고에 정해진 선반이 있어요', 'Conflict');
    };
    fireEvent.click(
      await within(box).findByRole('button', { name: '다시 확인' })
    );

    expect(
      await within(box).findByText('다른 창고에 정해진 선반이 있어요')
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(box).getByRole('button', { name: '변경하기' })
      ).toBeEnabled()
    );
  });

  it('29일이 지난 변경은 다시 확인을 권하지 않고 관리자에게 안내한다', async () => {
    const { reply, opts } = await restart(
      'sku-1',
      Date.now() - 30 * 86_400_000
    );
    const { calls, edit } = await openEdit(reply, opts);
    const { box } = await openChange(edit);

    expect(
      await within(box).findByText(
        '오래된 작업이 있어요: 선반 변경 1건(화이트 → Z-02-09). 관리자와 처리 내역을 확인해 주세요.'
      )
    ).toBeInTheDocument();
    expect(within(box).queryByRole('button', { name: '다시 확인' })).toBeNull();
    expect(
      within(box).getByRole('button', { name: '변경하기' })
    ).toBeDisabled();
    expect(sent(calls)).toEqual([]);
  });

  const receive = async (reply: Reply, opts: object) => {
    const view = renderStock(reply, opts);
    await screen.findByText('화이트');
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '입고' }
      )
    );
    const box = await screen.findByRole('dialog', { name: '상품 입고' });
    type(within(box).getByLabelText('화이트 입고수량'), '7');
    const go = () =>
      fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    const received = () =>
      view.calls.filter((c) => c.path === '/inbound/simple');

    return { ...view, box, go, received };
  };

  it('풀릴 때까지 그 상품을 입고하지 않고, 풀리면 새 선반으로 입고한다', async () => {
    const { reply, opts } = await restart();
    const { box, go, received } = await receive(reply, opts);
    await screen.findByText(/선반 변경 1건/);

    go();
    expect(await within(box).findByText(isBlocked)).toBeInTheDocument();
    expect(received()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: '처리 내역 확인' }));
    await waitFor(() =>
      expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09')
    );
    await settle();
    go();
    expect(
      await within(box).findByText('화이트 7개 → Z-02-09')
    ).toBeInTheDocument();
    expect(received()).toHaveLength(1);
    expect(received()[0].body).toMatchObject({
      items: [{ skuId: 'sku-1', quantity: 7, locationId: 'loc-Z-02-09' }],
    });
  });

  it('다른 상품의 선반 변경은 입고를 막지 않는다', async () => {
    const { reply, opts } = await restart('sku-9');
    const { box, go, received } = await receive(reply, opts);
    await screen.findByText(/선반 변경 1건/);
    go();
    expect(
      await within(box).findByText('화이트 7개 → D-04-12')
    ).toBeInTheDocument();
    expect(received()).toHaveLength(1);
  });
});
