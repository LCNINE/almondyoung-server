import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Outlet } from '@tanstack/react-router';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../core/data/httpClient';
import { StaffNamesClientProvider } from '../domains/inbound/staffNames';
import {
  group,
  page,
  renderStock,
  type Call,
} from './__fixtures__/renderStock';

const item = (over: object = {}) => ({
  id: 'h-1',
  kind: 'move',
  occurredAt: '2026-12-23T02:18:00.000Z',
  fromCode: '입고존',
  toCode: 'Z-02-09',
  quantity: 1200,
  actorId: null,
  ...over,
});
const usual = item({
  id: 'h-0',
  kind: 'usual',
  occurredAt: '2026-12-23T15:20:00.000Z',
  fromCode: null,
  quantity: null,
});

const queryOf = (call: Call) =>
  Object.fromEntries(new URLSearchParams(call.path.split('?')[1]));
const reads = (calls: Call[]) =>
  calls
    .filter((c) => c.path.startsWith('/movement/shelf-history?'))
    .map(queryOf);

async function open(
  answer: (query: Record<string, string>) => unknown,
  opts: Parameters<typeof renderStock>[1] = {}
) {
  const view = renderStock((call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group()]);
    if (call.path === '/inventory/skus/sku-1')
      return { id: 'sku-1', code: 'C-1', name: '화이트', barcodes: [] };
    if (call.path.startsWith('/movement/shelf-history?'))
      return answer(queryOf(call));

    return {};
  }, opts);
  fireEvent.click(await screen.findByRole('button', { name: '수정' }));
  const edit = await screen.findByRole('dialog', { name: '옵션 수정' });
  await waitFor(() =>
    expect(within(edit).getByLabelText('옵션명')).toHaveValue('화이트')
  );
  const button = within(edit).getByRole('button', { name: '선반 내역' });
  act(() => button.focus());
  fireEvent.click(button);

  return {
    ...view,
    edit,
    box: await screen.findByRole('dialog', { name: '선반 내역' }),
  };
}

const cells = (box: HTMLElement) =>
  within(box)
    .getAllByRole('row')
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    );
const button = (box: HTMLElement, name: string) =>
  within(box).getByRole('button', { name });

describe('선반 내역 창', () => {
  it('상품과 내역을 최근 것부터 한국 시간으로 보이고, 첫 쪽은 커서 없이 읽는다', async () => {
    const { calls, box } = await open(() => ({
      items: [usual, item()],
      nextCursor: null,
    }));

    await within(box).findAllByText('Z-02-09');
    expect(
      within(box).getByText('프로 엣지 반영구 디자인 펜슬')
    ).toBeInTheDocument();
    expect(within(box).getByText('화이트')).toBeInTheDocument();
    expect(
      within(box)
        .getAllByRole('columnheader')
        .map((h) => h.textContent)
    ).toEqual([
      '일시',
      '내용',
      '이전 선반',
      '바뀐 선반',
      '옮긴 수량',
      '작업자',
    ]);
    expect(cells(box)).toEqual([
      ['2026-12-24 00:20', '정해진 선반 변경', '없음', 'Z-02-09', '-', '-'],
      ['2026-12-23 11:18', '물건 옮김', '입고존', 'Z-02-09', '1,200 개', '-'],
    ]);
    expect(reads(calls)).toEqual([
      { skuId: 'sku-1', warehouseId: 'w-1', kind: 'all' },
    ]);
    expect(within(box).queryByRole('button', { name: '더 보기' })).toBeNull();
  });

  it('더 보기로 이어 읽고, 종류를 바꾸거나 돌아오면 처음 쪽부터 읽는다', async () => {
    const { calls, box } = await open(({ cursor }) =>
      cursor
        ? { items: [item({ id: 'h-2', toCode: 'B-01-01' })], nextCursor: null }
        : { items: [item()], nextCursor: 'next' }
    );
    fireEvent.click(
      await within(box).findByRole('button', { name: '더 보기' })
    );
    await within(box).findByText('B-01-01');
    expect(cells(box)).toHaveLength(2);

    fireEvent.click(button(box, '물건 옮김'));
    expect(button(box, '물건 옮김')).toHaveAttribute('aria-pressed', 'true');
    await within(box).findByText('Z-02-09');
    fireEvent.click(button(box, '전체'));
    await within(box).findByText('Z-02-09');
    expect(within(box).queryByText('B-01-01')).toBeNull();
    expect(reads(calls).map((q) => [q.kind, q.cursor])).toEqual([
      ['all', undefined],
      ['all', 'next'],
      ['move', undefined],
      ['all', undefined],
    ]);
  });

  it('작업자는 이름으로 보이고, 이름을 모르면 - 로 보인다', async () => {
    const staff: ApiClient = {
      request: vi
        .fn()
        .mockResolvedValue({ data: [{ id: 'w-kim', name: '김작업' }] }),
    };
    const { box } = await open(
      () => ({
        items: [
          item({ id: 'h-1', actorId: 'w-kim' }),
          item({ id: 'h-2', actorId: 'w-gone' }),
        ],
        nextCursor: null,
      }),
      {
        session: {
          bootstrap: async () => {},
          isAuthenticated: () => true,
          getAccessToken: async () => 'tok',
          login: async () => {},
          logout: async () => {},
          subscribe: () => () => {},
          identity: async () => ({ id: 'me', name: '나' }),
        },
        shell: (
          <StaffNamesClientProvider client={staff}>
            <Outlet />
          </StaffNamesClientProvider>
        ),
      }
    );

    expect(await within(box).findByText('김작업')).toBeInTheDocument();
    expect(cells(box).map((c) => c[5])).toEqual(['김작업', '-']);
  });

  it('다음 쪽을 읽는 사이 종류를 바꾸면 늦게 온 쪽을 섞지 않는다', async () => {
    let release = () => {};
    const slow = new Promise<void>((done) => {
      release = done;
    });
    const { calls, box } = await open(async ({ kind, cursor }) => {
      if (kind === 'usual') return { items: [usual], nextCursor: null };
      if (!cursor) return { items: [item()], nextCursor: 'next' };

      await slow;

      return {
        items: [item({ id: 'h-2', toCode: 'B-01-01' })],
        nextCursor: null,
      };
    });
    fireEvent.click(
      await within(box).findByRole('button', { name: '더 보기' })
    );
    await waitFor(() => expect(reads(calls)).toHaveLength(2));
    fireEvent.click(button(box, '정해진 선반 변경'));
    await within(box).findByText('없음');
    await act(async () => release());

    expect(cells(box)).toHaveLength(1);
    expect(within(box).queryByText('B-01-01')).toBeNull();
  });

  it('빈 목록을 다시 읽다 실패하면 빈 문구 없이 실패만 알린다', async () => {
    let down = false;
    const { box, queryClient } = await open(() => {
      if (down) throw new Error('down');

      return { items: [], nextCursor: null };
    });
    await within(box).findByText('아직 선반이 바뀐 적이 없어요');
    down = true;
    await act(
      async () =>
        void (await queryClient.invalidateQueries({
          queryKey: ['shelf-history'],
        }))
    );

    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    expect(within(box).queryByText(/적이 없어요/)).toBeNull();
  });

  it('종류마다 빈 문구가 다르다', async () => {
    const { box } = await open(() => ({ items: [], nextCursor: null }));

    expect(
      await within(box).findByText('아직 선반이 바뀐 적이 없어요')
    ).toBeInTheDocument();
    fireEvent.click(button(box, '정해진 선반 변경'));
    expect(
      await within(box).findByText('정해진 선반이 바뀐 적이 없어요')
    ).toBeInTheDocument();
    fireEvent.click(button(box, '물건 옮김'));
    expect(
      await within(box).findByText('선반을 옮긴 적이 없어요')
    ).toBeInTheDocument();
  });

  it('읽지 못하면 빈 목록이라고 하지 않고 다시 불러오게 한다', async () => {
    let down = true;
    const { box } = await open(() => {
      if (down) throw new Error('down');

      return { items: [item()], nextCursor: null };
    });

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '선반 내역을 불러오지 못했어요'
    );
    expect(within(box).queryByText(/적이 없어요/)).toBeNull();
    down = false;
    fireEvent.click(button(box, '다시 불러오기'));
    expect(await within(box).findByText('Z-02-09')).toBeInTheDocument();
  });

  it('이어 읽지 못하면 읽은 줄은 두고, 커서가 거절됐으면 처음부터 읽는다', async () => {
    let refused = true;
    const { calls, box } = await open(({ cursor }) => {
      if (cursor && refused) {
        refused = false;
        throw new ApiError('x', 400, 'Bad Request');
      }

      return { items: [item()], nextCursor: cursor ? null : 'next' };
    });
    fireEvent.click(
      await within(box).findByRole('button', { name: '더 보기' })
    );
    await within(box).findByRole('alert');
    expect(cells(box)).toHaveLength(1);

    fireEvent.click(button(box, '다시 불러오기'));
    await waitFor(() => expect(reads(calls)).toHaveLength(3));
    expect(reads(calls)[2].cursor).toBeUndefined();
  });

  it('Esc 는 내역 창만 닫는다', async () => {
    const { edit, box } = await open(() => ({ items: [], nextCursor: null }));
    expect(edit.closest('[inert]')).not.toBeNull();
    act(() => void fireEvent.keyDown(window, { key: 'Escape' }));

    expect(box).not.toBeInTheDocument();
    expect(edit).toBeInTheDocument();
    expect(
      within(edit).getByRole('button', { name: '선반 내역' })
    ).toHaveFocus();
  });
});
