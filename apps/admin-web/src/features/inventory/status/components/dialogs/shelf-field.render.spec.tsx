/**
 * @jest-environment jsdom
 */
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { client } from '@/lib/api/client';
import { CustomError } from '@/lib/api/customError';
import type { ShelfDto, UsualShelfDto } from '@/lib/types/dto/inventory';
import { usualShelf } from '../../hooks/use-shelves';
import { ShelfField } from './shelf-field';

jest.mock('@/lib/api/client', () => ({
  client: { get: jest.fn(), post: jest.fn() },
}));

let mockCanCreate = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockCanCreate }),
}));

type ShelfSku = UsualShelfDto & { skuId: string };
type Call = { method: string; path: string; body?: unknown };

const codeOf = (body: unknown) =>
  typeof body === 'object' && body && 'code' in body ? String(body.code) : '';
type Reply = (call: Call) => unknown;

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // 크기가 0 이면 칸이 화면 밖으로 밀린 것으로 보고 목록을 감춘다.
  const at = { x: 10, y: 10, left: 10, top: 10, width: 100, height: 20 };
  const rect = { ...at, right: 110, bottom: 30, toJSON: () => at };
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  jest.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(700);
});

const scrollIntoView = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'scrollIntoView'
);

afterEach(() => {
  cleanup();

  if (scrollIntoView) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

afterAll(() => {
  jest.restoreAllMocks();
  Reflect.deleteProperty(globalThis, 'ResizeObserver');
});

const REGISTERED = [
  'A-01-02',
  'Z-01-02',
  ...Array.from({ length: 9 }, (_, i) => `Z-02-0${i + 1}`),
];
const idOf = (code: string) => `id-${code}`;
const searchOf = (path: string) =>
  new URLSearchParams(path.split('?')[1]).get('search');

const known: ShelfSku = {
  skuId: 'sku-1',
  usualShelfId: idOf('Z-02-09'),
  usualShelfCode: 'Z-02-09',
  canRememberUsual: false,
};
const fresh: ShelfSku = {
  skuId: 'sku-1',
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
};

const details = [
  [idOf('Z-02-09'), 'Z-02-09', 'ON_HAND', 220],
  [idOf('A-01-02'), 'A-01-02', 'ON_HAND', 12],
  ['zone', 'INBOUND', 'ON_HAND', 5],
  [idOf('Z-01-02'), 'Z-01-02', 'ON_HAND', 0],
].map(([locationId, locationCode, stockState, quantity]) => ({
  locationId,
  locationCode,
  stockState,
  quantity,
}));

const defaults =
  (stock = details): Reply =>
  (call) => {
    if (call.path.includes('/inventory/stocks/sku/'))
      return { summary: null, details: stock };
    if (call.path.endsWith('/columns'))
      return [{ columnName: 'A' }, { columnName: 'Z' }];
    if (call.path.includes('/racks')) return [{ rackNumber: 2 }];
    if (call.path.endsWith('/shelves')) {
      const code = codeOf(call.body);

      return { id: idOf(code), code };
    }
    if (call.path.includes('isSystem=true'))
      return { items: [{ id: 'zone', code: 'INBOUND' }], total: 1 };

    const items = REGISTERED.filter((c) =>
      c.includes(searchOf(call.path) ?? '')
    ).map((code) => ({ id: idOf(code), code, displayName: code }));

    return { items, total: items.length };
  };

function setup({
  sku = known,
  reply = defaults(),
  canCreate = true,
  invalid,
}: {
  sku?: ShelfSku;
  reply?: Reply;
  canCreate?: boolean;
  invalid?: boolean;
} = {}) {
  const calls: Call[] = [];
  const onPick = jest.fn<void, [ShelfDto, boolean]>();
  const onDone = jest.fn();
  const onClose = jest.fn();
  const answer = async (call: Call) => {
    calls.push(call);

    return { data: await reply(call) };
  };

  mockCanCreate = canCreate;
  jest
    .mocked(client.get)
    .mockImplementation((path) => answer({ method: 'GET', path }));
  jest
    .mocked(client.post)
    .mockImplementation((path, sent) =>
      answer({ method: 'POST', path, body: sent })
    );

  function Harness() {
    const usual = usualShelf(sku);
    const [value, setValue] = useState<ShelfDto | null>(usual);
    const [text, setText] = useState(usual?.code ?? '');
    const [warehouseId, setWarehouseId] = useState('w-1');

    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogTitle>입고</DialogTitle>
          <ShelfField
            sku={sku}
            warehouseId={warehouseId}
            label="화이트 위치"
            value={value}
            text={text}
            invalid={invalid}
            onText={(next) => {
              setText(next);
              setValue(null);
            }}
            onPick={(shelf, chosen) => {
              onPick(shelf, chosen);
              setValue(shelf);
              setText(shelf.code);
            }}
            onDone={onDone}
          />
          <button type="button">다른 곳</button>
          <button type="button" onClick={() => setWarehouseId('w-2')}>
            창고 바꾸기
          </button>
        </DialogContent>
      </Dialog>
    );
  }

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Harness />
    </QueryClientProvider>
  );

  const input = screen.getByRole<HTMLInputElement>('combobox', {
    name: '화이트 위치',
  });
  const type = (value: string) => {
    act(() => input.focus());
    fireEvent.change(input, { target: { value } });
  };
  const press = (key: string) => fireEvent.keyDown(input, { key });
  const created = () => calls.filter((c) => c.method === 'POST');

  return { calls, input, type, press, created, onPick, onDone, onClose };
}

const options = () =>
  screen.queryAllByRole('option').map((o) => o.textContent ?? '');

describe('위치 칸', () => {
  it('누르면 정해진 선반이 맨 위, 재고가 있는 다른 선반이 그 아래 나온다', async () => {
    const { input } = setup();

    act(() => input.focus());

    await waitFor(() =>
      expect(options()).toEqual(['Z-02-09정해진 선반', 'A-01-02지금 12개 있음'])
    );
    expect(
      screen.getByText('다른 선반은 번호를 적거나 찍어 주세요')
    ).toBeTruthy();
    expect(input.getAttribute('aria-expanded')).toBe('true');
  });

  it('후보가 없으면 번호를 적거나 찍어 달라고 한다', async () => {
    const { input } = setup({ sku: fresh, reply: defaults([]) });

    act(() => input.focus());

    expect(
      await screen.findByText('선반 번호를 적거나 찍어 주세요')
    ).toBeTruthy();
    expect(input.placeholder).toBe('나중에 정하기');
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('글자를 적으면 등록된 선반을 7개까지 보여 준다', async () => {
    const { type } = setup();

    type('z02');

    await waitFor(() => expect(options()).toHaveLength(7));
    expect(options()[0]).toBe('Z-02-01');
  });

  it('화살표로 고르고 Enter 를 누르면 골라지고 다음 칸으로 간다', async () => {
    const { input, press, onPick, onDone } = setup();
    act(() => input.focus());
    await waitFor(() => expect(options()).toHaveLength(2));

    press('ArrowDown');
    press('ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getAllByRole('option')[1].id
    );
    press('Enter');

    expect(onPick).toHaveBeenCalledWith(
      { id: idOf('A-01-02'), code: 'A-01-02' },
      true
    );
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('A-01-02');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByText('원래 선반 Z-02-09')).toBeTruthy();
  });

  it('검색 응답이 오기 전에 Enter 를 눌러도 정확히 맞는 선반을 찾아 고른다', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const base = defaults();
    const { type, press, onPick, onDone } = setup({
      reply: async (call) => {
        if (call.path.includes('search=')) await gate;

        return base(call);
      },
    });

    type('z0102');
    press('Enter');
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByText(/없는 선반이에요/)).toBeNull();

    release();

    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        { id: idOf('Z-01-02'), code: 'Z-01-02' },
        true
      )
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('찾는 동안 글자를 고치면 앞 결과로 고르지 않는다', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const base = defaults();
    const { input, type, press, onPick } = setup({
      reply: async (call) => {
        if (call.path.includes('search=')) await gate;

        return base(call);
      },
    });

    type('z0102');
    press('Enter');
    type('z02');
    release();

    await waitFor(() => expect(options()).toHaveLength(7));
    expect(onPick).not.toHaveBeenCalled();
    expect(input.value).toBe('z02');
  });

  it('다 적고 다른 칸으로 가도 골라지고, 옮긴 포커스는 그대로 둔다', async () => {
    const { type, onPick, onDone } = setup();

    type('z0102');
    act(() => screen.getByRole('button', { name: '다른 곳' }).focus());

    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        { id: idOf('Z-01-02'), code: 'Z-01-02' },
        false
      )
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '다른 곳' })
    );
  });

  it('Esc 는 목록만 닫고, 닫힌 뒤에야 바깥 창으로 간다', async () => {
    const { input, press, onClose } = setup();
    act(() => input.focus());
    await screen.findByRole('listbox');

    press('Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('없는 번호는 Enter 만으로 만들어지지 않고, ↓ 로 고른 뒤 Enter 면 만든다', async () => {
    const { type, press, created, onPick, onDone } = setup();
    type('z0211');
    const make = await screen.findByRole('option', {
      name: 'Z-02-11 새로 만들기',
    });
    expect(make).toBeTruthy();
    expect(screen.queryByText(/처음 쓰는 랙/)).toBeNull();

    press('Enter');
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(created()).toEqual([]);
    expect(onPick).not.toHaveBeenCalled();

    press('ArrowDown');
    press('Enter');
    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        { id: idOf('Z-02-11'), code: 'Z-02-11' },
        true
      )
    );
    expect(created()).toMatchObject([
      {
        path: expect.stringMatching(/\/locations\/warehouses\/w-1\/shelves$/),
        body: { code: 'Z-02-11' },
      },
    ]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.getByText('새로 만든 선반')).toBeTruthy();
  });

  it('처음 쓰는 랙이면 번호를 확인해 달라고 하고 만들 수 있다', async () => {
    const { type, created } = setup();
    type('z-1-11');

    fireEvent.click(
      await screen.findByRole('option', { name: 'Z-01-11 새로 만들기' })
    );

    expect(
      screen.getByText('Z-01은 처음 쓰는 랙이에요. 번호가 맞는지 확인해 주세요')
    ).toBeTruthy();
    await waitFor(() => expect(created()).toHaveLength(1));
  });

  it('없는 열이면 만들지 않는다', async () => {
    const { type } = setup();
    type('q0101');

    expect(
      await screen.findByText('Q열이 없어요. 번호를 다시 확인해 주세요')
    ).toBeTruthy();
    expect(options()).toEqual([]);
  });

  it('끝까지 적지 않은 없는 번호는 끝까지 적어 달라고 한다', async () => {
    const { type } = setup();
    type('q9');

    expect(
      await screen.findByText(
        '없는 선반이에요. A-01-02처럼 끝까지 적으면 새로 만들 수 있어요'
      )
    ).toBeTruthy();
  });

  it('만들 권한이 없으면 관리자에게 요청하라고 한다', async () => {
    const { type, calls } = setup({ canCreate: false });
    type('z0211');

    expect(
      await screen.findByText('없는 선반이에요. 관리자에게 요청해 주세요')
    ).toBeTruthy();
    expect(options()).toEqual([]);
    expect(calls.some((c) => c.path.endsWith('/columns'))).toBe(false);
  });

  it('만들지 못하면 서버가 알려 준 이유를 칸 아래에 보이고 적은 글자를 둔다', async () => {
    const base = defaults();
    const { input, type, onPick } = setup({
      reply: (call) => {
        if (call.path.endsWith('/shelves'))
          throw new CustomError({
            message: '쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요',
            statusCode: 409,
          });

        return base(call);
      },
    });
    type('z0211');
    fireEvent.click(
      await screen.findByRole('option', { name: 'Z-02-11 새로 만들기' })
    );

    expect((await screen.findByRole('alert')).textContent).toBe(
      '쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요'
    );
    expect(input.value).toBe('z0211');
    expect(onPick).not.toHaveBeenCalled();
  });

  it('선반을 찾지 못하는 상태면 없다고 하지 않고 오류를 보인다', async () => {
    const base = defaults();
    const { type, press } = setup({
      reply: (call) => {
        if (call.path.includes('search=')) throw new Error('끊김');

        return base(call);
      },
    });
    type('z0211');
    press('Enter');

    expect((await screen.findByRole('alert')).textContent).toBe('끊김');
    expect(screen.queryByText(/없는 선반이에요/)).toBeNull();
  });

  it('칸 밑 글씨가 정해진 선반이 있는 상품의 상태를 알려 준다', () => {
    const { type } = setup();
    expect(screen.getByText('정해진 선반')).toBeTruthy();

    type('');
    expect(screen.getByText('선반을 적어 주세요')).toBeTruthy();

    type('z');
    expect(screen.getByText('원래 선반 Z-02-09')).toBeTruthy();
  });

  it('정해진 선반이 없으면 비워 둘 수 있고, 고르면 기억한다고 알려 준다', async () => {
    const { type, press } = setup({ sku: fresh });
    expect(
      screen.getByText('정해진 선반이 없어요. 비워 두면 적치에 남아요')
    ).toBeTruthy();

    type('A-01-02');
    press('Enter');

    expect(await screen.findByText('이 상품의 선반으로 기억해요')).toBeTruthy();
  });

  it('서버가 기억하지 못하는 상품이면 기억한다고 하지 않는다', async () => {
    const { type, press, onPick } = setup({
      sku: { ...fresh, canRememberUsual: false },
    });

    type('A-01-02');
    press('Enter');

    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(screen.queryByText('이 상품의 선반으로 기억해요')).toBeNull();
  });

  it('틀린 칸이면 보조 기기에도 알린다', () => {
    const { input } = setup({ invalid: true });

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  function gated(slow: (call: Call) => boolean, base = defaults()) {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const reply: Reply = async (call) => {
      if (slow(call)) await gate;

      return base(call);
    };

    return { reply, release: () => release() };
  }
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });

  it('새 글자의 검색이 오기 전에는 앞 검색의 선반을 키보드로도 마우스로도 고를 수 없다', async () => {
    const { reply, release } = gated((c) => searchOf(c.path) === 'Z-01-02');
    const { type, press, onPick } = setup({ reply });
    type('z02');
    await waitFor(() => expect(options()).toHaveLength(7));

    type('Z-01-02');
    expect(screen.queryAllByRole('option')).toEqual([]);
    press('ArrowDown');
    press('Enter');
    await settle();
    expect(onPick).not.toHaveBeenCalled();

    release();
    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        { id: idOf('Z-01-02'), code: 'Z-01-02' },
        true
      )
    );
  });

  it('새로 만들기를 연달아 눌러도 한 번만 만든다', async () => {
    const { type, press, created, onPick } = setup();
    type('z0211');
    await screen.findByRole('option', { name: 'Z-02-11 새로 만들기' });

    press('ArrowDown');
    act(() => {
      press('Enter');
      press('Enter');
    });

    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(created()).toHaveLength(1);
  });

  it('없는 번호를 적고 떠나기만 하면 만들지 않는다', async () => {
    const { type, press, created } = setup();
    type('z0211');
    await screen.findByRole('option', { name: 'Z-02-11 새로 만들기' });
    press('ArrowDown');
    act(() => screen.getByRole('button', { name: '다른 곳' }).focus());
    await settle();

    expect(created()).toEqual([]);
  });

  it('찾는 동안 창고가 바뀌면 앞 창고의 선반을 고르지 않는다', async () => {
    const { reply, release } = gated((c) => c.path.includes('search='));
    const { type, press, onPick } = setup({ reply });
    type('Z-01-02');
    press('Enter');
    fireEvent.click(screen.getByRole('button', { name: '창고 바꾸기' }));
    release();
    await settle();

    expect(onPick).not.toHaveBeenCalled();
  });

  it.each([[true], [false]])(
    '비슷한 선반이 한 쪽을 넘으면 정확히 찾은 뒤에 새로 만들기를 정한다 (이미 있음 %s)',
    async (registered) => {
      const base = defaults();
      const { reply, release } = gated(
        (c) => c.path.includes('limit=100'),
        (call) => {
          if (searchOf(call.path) !== 'Z-02-11') return base(call);

          const items = Array.from({ length: 20 }, (_, i) => ({
            id: `p-${i}`,
            code: `Z-02-11${i}`,
          }));

          return call.path.includes('limit=100')
            ? {
                items: registered
                  ? [...items, { id: 'late', code: 'Z-02-11' }]
                  : items,
                total: 21,
              }
            : { items, total: 21 };
        }
      );
      const { type } = setup({ reply });
      const make = () =>
        screen.queryByRole('option', { name: 'Z-02-11 새로 만들기' });
      type('Z-02-11');
      await waitFor(() => expect(options()).toHaveLength(7));
      expect(make()).toBeNull();

      release();
      await waitFor(() =>
        registered
          ? expect(options()[0]).toBe('Z-02-11')
          : expect(make()).toBeTruthy()
      );
      if (registered) expect(make()).toBeNull();
    }
  );

  it('지금 검색이 다 왔으면 전에 정확히 찾아 둔 결과를 쓰지 않는다', async () => {
    const base = defaults();
    let gone = false;
    const { type } = setup({
      reply: (call) => {
        if (searchOf(call.path) !== 'Z-02-11') return base(call);
        if (gone)
          return call.path.includes('limit=100')
            ? new Promise(() => {})
            : { items: [], total: 0 };

        const items = Array.from({ length: 20 }, (_, i) => ({
          id: `p-${i}`,
          code: `Z-02-11${i}`,
        }));

        return call.path.includes('limit=100')
          ? { items: [...items, { id: 'late', code: 'Z-02-11' }], total: 21 }
          : { items, total: 21 };
      },
    });
    type('Z-02-11');
    await waitFor(() => expect(options()[0]).toBe('Z-02-11'));

    type('z');
    gone = true;
    type('Z-02-11');

    await waitFor(() => expect(options()).toEqual(['Z-02-11 새로 만들기']));
  });

  it('화살표로 고른 선반이 목록에 보이게 한다', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.textContent ?? '');
    };
    const { input, press } = setup();
    act(() => input.focus());
    await waitFor(() => expect(options()).toHaveLength(2));
    press('ArrowDown');
    press('ArrowDown');

    expect(seen).toEqual(['Z-02-09정해진 선반', 'A-01-02지금 12개 있음']);
  });

  it('목록 아래 안내도 칸의 설명으로 읽힌다', async () => {
    const { input, type } = setup();
    type('q0101');
    const guide = await screen.findByText(
      'Q열이 없어요. 번호를 다시 확인해 주세요'
    );
    const described = () =>
      input.getAttribute('aria-describedby')?.split(' ') ?? [];

    expect(described()).toContain(guide.id);
    expect(described()).toHaveLength(2);

    act(() => screen.getByRole('button', { name: '다른 곳' }).focus());
    expect(described()).toHaveLength(1);
  });

  it('선반 id 는 있는데 번호가 없으면 없다고 하지 않고 읽지 못했다고 한다', () => {
    setup({ sku: { ...known, usualShelfCode: null } });

    expect(screen.getByText('정해진 선반을 읽지 못했어요')).toBeTruthy();
  });
});
