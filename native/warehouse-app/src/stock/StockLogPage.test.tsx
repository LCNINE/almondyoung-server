import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, ConflictError, NetworkError } from '../core/data/httpClient';
import type { WorkPermissions } from '../core/operations/OperationContext';
import { createOperationStore } from '../core/operations/operationStore';
import { receiptFixture } from '../domains/inbound/__fixtures__/workRuntime';
import type { ReceiptLineState } from '../domains/inbound/receiptState';
import { renderStock, type Call } from './__fixtures__/renderStock';
import type { StockEventRow } from './types';

const event = (over: Partial<StockEventRow> = {}): StockEventRow => ({
  id: 'e-1',
  occurredAt: '2026-12-21T05:07:00.000Z',
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '화이트',
  groupName: '프로 엣지 반영구 디자인 펜슬',
  locationCode: 'C-03-11',
  quantity: 5,
  reason: '거래처 입고',
  actorId: null,
  cancelled: false,
  isReversal: false,
  ...over,
});

const PERMISSIONS = { stockAdjust: true, inboundShipmentOperate: true };

const eventsReply =
  (rows: StockEventRow[], total = rows.length) =>
  (call: Call) => {
    if (call.path === '/inventory/work-context') {
      return { permissions: PERMISSIONS };
    }

    if (call.method === 'DELETE') {
      return undefined;
    }

    if (call.path.startsWith('/inventory/stocks/events?')) {
      return { data: rows, total };
    }

    return { data: [], total: 0 };
  };

const listCalls = (calls: Call[]) =>
  calls.filter((c) => c.path.startsWith('/inventory/stocks/events?'));

const deleteCalls = (calls: Call[]) =>
  calls.filter((c) => c.method === 'DELETE');

const CHECKING = '재고 조정 권한을 확인하고 있어요.';

const loadedRows = async () => {
  await screen.findAllByRole('checkbox');
  await waitFor(() => expect(screen.queryByText(CHECKING)).toBeNull());

  return screen.getAllByRole('row');
};

const setDate = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('2-⑤ 입출고 목록', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T15:30:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('입고 기록은 내부 값 대신 입고 방법과 작업메모를 보여 준다', async () => {
    renderStock(
      eventsReply([
        event({ reason: 'simple_inbound', memo: '테스트' }),
        event({ id: 'e-2', reason: 'simple_inbound', memo: null }),
      ]),
      { at: '/stock/log' }
    );

    expect(
      await screen.findByRole('cell', { name: '간편입고 · 테스트' })
    ).toBeInTheDocument();
    expect(screen.queryByText(/simple_inbound/)).toBeNull();
  });

  it('적치와 회송 기록은 고를 수 없고 어디서 취소하는지 알린다', async () => {
    renderStock(
      eventsReply([
        event({
          type: 'move',
          transitionType: 'MOVE',
          reason: 'putaway_internal_move',
        }),
        event({
          id: 'e-2',
          type: 'adjust',
          transitionType: 'ADJUST_DOWN',
          reason: 'RETURN',
        }),
        event({ id: 'e-3', type: 'move', transitionType: 'MOVE' }),
      ]),
      { at: '/stock/log' }
    );

    expect(
      await screen.findAllByRole('cell', {
        name: '입고 화면에서 취소하는 기록이에요',
      })
    ).toHaveLength(2);
    await loadedRows();
    const [putaway, returned, moved] = screen.getAllByRole('checkbox');
    expect(putaway).toBeDisabled();
    expect(returned).toBeDisabled();
    expect(moved).toBeEnabled();
  });

  it('들어오면 오늘 하루 기록을 첫 쪽부터 받는다', async () => {
    const { calls } = renderStock(eventsReply([]), { at: '/stock/log' });

    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    expect(listCalls(calls)[0].path).toBe(
      '/inventory/stocks/events?warehouseId=w-1&from=2026-12-22&to=2026-12-22&page=1&limit=20'
    );
    expect(screen.getByLabelText('기간 시작')).toHaveValue('2026-12-22');
    expect(screen.getByLabelText('기간 끝')).toHaveValue('2026-12-22');
  });

  it('표 머리를 보이고 결과가 없으면 안내한다', async () => {
    renderStock(eventsReply([]), { at: '/stock/log' });

    const table = await screen.findByRole('table', { name: '입출고 목록' });

    for (const col of [
      '일자',
      '구분',
      '상품명',
      '옵션명',
      '창고명',
      '입력구분',
      '작업구분',
      '수량',
      '작업자',
      '메모',
    ]) {
      expect(
        within(table).getByRole('columnheader', { name: col })
      ).toBeInTheDocument();
    }

    expect(
      await screen.findByText('조건에 맞는 기록이 없어요')
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/창고 전체 입출고 목록은 아직 볼 수 없어요/)
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();
  });

  it('줄마다 일자·구분·상품명·옵션명·창고명·수량·메모를 보인다', async () => {
    renderStock(
      eventsReply([
        event(),
        event({
          id: 'e-2',
          type: 'out',
          transitionType: 'SHIP',
          groupName: null,
          skuName: '단품 크림',
          quantity: -2,
          reason: null,
        }),
      ]),
      { at: '/stock/log' }
    );

    const rows = await loadedRows();
    const first = within(rows[1]);
    const second = within(rows[2]);

    expect(first.getByText('12-21 14:07')).toBeInTheDocument();
    expect(first.getByText('입고')).toBeInTheDocument();
    expect(first.getByText('프로 엣지 반영구 디자인 펜슬')).toBeInTheDocument();
    expect(first.getByText('화이트')).toBeInTheDocument();
    expect(first.getByText('부천 물류창고')).toBeInTheDocument();
    expect(first.getByText('5')).toBeInTheDocument();
    expect(first.getByText('거래처 입고')).toBeInTheDocument();
    expect(second.getByText('출고')).toBeInTheDocument();
    expect(second.getAllByText('단품 크림')).toHaveLength(2);
    expect(second.getByText('-2')).toBeInTheDocument();
  });

  it('구분과 상품명으로 다시 찾으면 첫 쪽부터 받는다', async () => {
    const { calls } = renderStock(eventsReply([]), { at: '/stock/log' });

    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '구분' }));
    fireEvent.click(await screen.findByRole('option', { name: /출고/ }));
    fireEvent.change(screen.getByLabelText('상품명'), {
      target: { value: '펜슬' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => expect(listCalls(calls)).toHaveLength(2));

    expect(listCalls(calls)[1].path).toContain(
      'type=out&search=%ED%8E%9C%EC%8A%AC&page=1'
    );
  });

  it('시작일이 종료일보다 늦으면 요청하지 않고 안내한다', async () => {
    const { calls } = renderStock(eventsReply([]), { at: '/stock/log' });

    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    setDate('기간 시작', '2026-12-23');
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    expect(
      await screen.findByText('시작일이 종료일보다 늦어요')
    ).toBeInTheDocument();
    expect(listCalls(calls)).toHaveLength(1);
  });

  it('시작일을 넣어 기간이 92일을 넘으면 요청하지 않고 안내한다', async () => {
    const { calls } = renderStock(eventsReply([]), { at: '/stock/log' });

    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    setDate('기간 시작', '2026-09-21');
    setDate('기간 끝', '2026-12-22');
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    expect(
      await screen.findByText('기간은 92일까지 볼 수 있어요')
    ).toBeInTheDocument();
    expect(listCalls(calls)).toHaveLength(1);

    setDate('기간 시작', '2026-09-22');
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => expect(listCalls(calls)).toHaveLength(2));

    expect(
      screen.queryByText('기간은 92일까지 볼 수 있어요')
    ).not.toBeInTheDocument();
    expect(listCalls(calls)[1].path).toContain('from=2026-09-22&to=2026-12-22');
  });

  it('취소된 기록과 취소 기록은 고를 수 없다', async () => {
    renderStock(
      eventsReply([
        event(),
        event({ id: 'e-2', cancelled: true }),
        event({ id: 'e-3', isReversal: true, quantity: -5 }),
      ]),
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    expect(within(rows[1]).getByRole('checkbox')).toBeEnabled();
    expect(within(rows[2]).getByRole('checkbox')).toBeDisabled();
    expect(within(rows[2]).getByText('취소됨')).toBeInTheDocument();
    expect(within(rows[3]).getByRole('checkbox')).toBeDisabled();
    expect(within(rows[3]).getByText('취소 기록')).toBeInTheDocument();
  });

  it('고른 기록을 취소하고 목록을 다시 받는다', async () => {
    const { calls } = renderStock(
      eventsReply([event(), event({ id: 'e-2', cancelled: true })]),
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));

    const confirm = await screen.findByRole('dialog', { name: '선택 취소' });

    expect(
      within(confirm).getByText('1건을 취소할까요? 반대 기록이 남아요')
    ).toBeInTheDocument();

    fireEvent.click(within(confirm).getByRole('button', { name: '취소하기' }));

    expect(await screen.findByText('1건 취소했어요')).toBeInTheDocument();
    expect(deleteCalls(calls)).toEqual([
      {
        method: 'DELETE',
        path: '/inventory/stocks/events/e-1/cancel',
        body: { reason: '물류앱 입출고 목록에서 취소' },
      },
    ]);
    await waitFor(() => expect(listCalls(calls)).toHaveLength(2));
    expect(within(rows[1]).getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();
  });

  describe('그사이 바뀐 기록', () => {
    /** 첫 줄을 골라 취소한다 */
    const cancelFirst = async () => {
      await loadedRows();
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      await confirmCancel();
    };
    const confirmCancel = async () => {
      fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
      fireEvent.click(
        within(
          await screen.findByRole('dialog', { name: '선택 취소' })
        ).getByRole('button', { name: '취소하기' })
      );
    };
    const gone = () => new ApiError('x', 404, 'NOT_FOUND');

    it.each(['edit-1', null])(
      '고른 때의 수정 번호를 보낸다. %s',
      async (lastEditId) => {
        let now: string | null = lastEditId;
        const { calls, queryClient } = renderStock(
          (call) =>
            eventsReply([
              event({ lastEditId: now }),
              event({ id: 'e-2', type: 'adjust', lastEditId: 'edit-9' }),
            ])(call),
          { at: '/stock/log' }
        );

        await loadedRows();
        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        now = 'edit-2';
        await act(() =>
          queryClient.refetchQueries({ queryKey: ['stock-events'] })
        );
        fireEvent.click(screen.getAllByRole('checkbox')[1]);
        await confirmCancel();
        await screen.findByText('2건 취소했어요');

        expect(deleteCalls(calls).map((call) => call.body)).toEqual([
          { reason: '물류앱 입출고 목록에서 취소', lastEditId },
          { reason: '물류앱 입출고 목록에서 취소', lastEditId: 'edit-9' },
        ]);
      }
    );

    it('다른 사람이 먼저 고쳤으면 까닭을 남긴다', async () => {
      const message =
        '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';
      const { calls } = renderStock(
        (call) => {
          if (call.method === 'DELETE') {
            throw new ConflictError(message, 'CONFLICT');
          }

          return eventsReply([event({ lastEditId: null })])(call);
        },
        { at: '/stock/log' }
      );

      await cancelFirst();

      expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
      expect(calls.some((c) => c.path.endsWith('/events/e-1'))).toBe(false);
    });

    it.each([
      ['응답 없음', new NetworkError('offline')],
      ['시간 초과', new ApiError('x', 408)],
      ['서버 오류', new ApiError('x', 502)],
    ])(
      '결과를 모르는데 기록이 없어졌으면 취소된 것으로 알린다. %s',
      async (_name, lost) => {
        renderStock(
          (call) => {
            if (call.method === 'DELETE') {
              throw lost;
            }

            if (call.path === '/inventory/stocks/events/e-1') {
              throw gone();
            }

            return eventsReply([event({ lastEditId: null })])(call);
          },
          { at: '/stock/log' }
        );

        await cancelFirst();

        expect(await screen.findByText('1건 취소했어요')).toBeInTheDocument();
      }
    );

    it('결과를 모르고 확인도 못 했다가 다시 보내 거절되면 기록이 없어졌는지 본다', async () => {
      let tries = 0;
      renderStock(
        (call) => {
          if (call.method === 'DELETE') {
            tries += 1;

            throw tries === 1
              ? new NetworkError('offline')
              : new ConflictError('다른 사람이 먼저 고쳤어요', 'CONFLICT');
          }

          if (call.path === '/inventory/stocks/events/e-1') {
            throw tries === 1 ? new NetworkError('offline') : gone();
          }

          return eventsReply([event({ lastEditId: null })])(call);
        },
        { at: '/stock/log' }
      );

      await cancelFirst();
      expect(await screen.findByText('1개는 못 했어요')).toBeInTheDocument();
      fireEvent.click(
        within(screen.getByRole('dialog', { name: '선택 취소' })).getByRole(
          'button',
          { name: '닫기' }
        )
      );
      await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());

      await cancelFirst();
      expect(await screen.findByText('1건 취소했어요')).toBeInTheDocument();
    });

    it.each([
      ['없는 주소', new ApiError('x', 404, 'Not Found')],
      ['코드 없음', new ApiError('x', 404)],
    ])(
      '기록이 없다는 답이 아닌 404 는 취소된 것으로 보지 않는다. %s',
      async (_name, error) => {
        renderStock(
          (call) => {
            if (call.method === 'DELETE') {
              throw new NetworkError('offline');
            }

            if (call.path === '/inventory/stocks/events/e-1') {
              throw error;
            }

            return eventsReply([event({ lastEditId: null })])(call);
          },
          { at: '/stock/log' }
        );

        await cancelFirst();

        expect(await screen.findByText('0건 취소했어요')).toBeInTheDocument();
        expect(screen.getByText('1개는 못 했어요')).toBeInTheDocument();
      }
    );

    it('수정 번호를 안 주는 옛 서버에서는 결과를 짐작하지 않는다', async () => {
      const { calls } = renderStock(
        (call) => {
          if (call.method === 'DELETE') {
            throw new NetworkError('offline');
          }

          if (call.path === '/inventory/stocks/events/e-1') {
            throw gone();
          }

          return eventsReply([event()])(call);
        },
        { at: '/stock/log' }
      );

      await cancelFirst();

      expect(await screen.findByText('0건 취소했어요')).toBeInTheDocument();
      expect(deleteCalls(calls)[0].body).toEqual({
        reason: '물류앱 입출고 목록에서 취소',
      });
    });
  });

  it.each([
    ['읽는 중', () => new Promise(() => {}), CHECKING],
    [
      '못 읽음',
      () => {
        throw new NetworkError('offline');
      },
      '재고 조정 권한을 확인하지 못했어요. 연결을 확인하고 다시 들어와 주세요.',
    ],
    [
      '권한을 안 보냄',
      () => ({}),
      '재고 조정 권한을 확인하지 못했어요. 연결을 확인하고 다시 들어와 주세요.',
    ],
  ])(
    '재고 조정 권한이 확인되기 전에는 고를 수 없다. %s',
    async (_name, context, text) => {
      renderStock(
        (call) =>
          call.path === '/inventory/work-context'
            ? context()
            : eventsReply([event()])(call),
        { at: '/stock/log' }
      );

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(await screen.findByRole('checkbox')).toBeDisabled();
      expect(screen.queryByText(/재고 조정 권한이 없어요/)).toBeNull();
    }
  );

  it('재고 조정 권한이 없으면 고를 수 없고 까닭을 보인다', async () => {
    renderStock(
      (call) =>
        call.path === '/inventory/work-context'
          ? { permissions: { ...PERMISSIONS, stockAdjust: false } }
          : eventsReply([event()])(call),
      { at: '/stock/log' }
    );

    expect(
      await screen.findByText(
        '재고 조정 권한이 없어요. 관리자에게 요청해 주세요.'
      )
    ).toBeInTheDocument();
    expect(await screen.findByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();
  });

  it('취소하면 옵션 내역과 재고 캐시도 비운다', async () => {
    const { queryClient } = renderStock(eventsReply([event()]), {
      at: '/stock/log',
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '선택 취소' })
      ).getByRole('button', { name: '취소하기' })
    );

    await screen.findByText('1건 취소했어요');

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);

    expect(keys).toEqual(
      expect.arrayContaining([
        ['stock-events'],
        ['stock-groups'],
        ['sku-stock-history'],
        ['sku-warehouse-stock'],
      ])
    );
  });

  it('취소가 도는 동안 버튼을 끄고 창을 닫지 않는다', async () => {
    let finish: () => void = () => {};
    const reply = eventsReply([event()]);
    const { calls } = renderStock(
      (call) => {
        if (call.method === 'DELETE') {
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        }

        return reply(call);
      },
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));

    const confirm = await screen.findByRole('dialog', { name: '선택 취소' });

    fireEvent.click(within(confirm).getByRole('button', { name: '취소하기' }));

    await waitFor(() => expect(deleteCalls(calls)).toHaveLength(1));

    expect(
      within(confirm).getByRole('button', { name: '취소하기' })
    ).toBeDisabled();
    expect(
      within(confirm).getByRole('button', { name: '닫기' })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(
      screen.getByRole('dialog', { name: '선택 취소' })
    ).toBeInTheDocument();

    finish();

    expect(await screen.findByText('1건 취소했어요')).toBeInTheDocument();
    expect(deleteCalls(calls)).toHaveLength(1);
  });

  it('못 한 취소는 결과 창에 이유를 보인다', async () => {
    const reply = eventsReply([event()]);

    renderStock(
      (call) => {
        if (call.method === 'DELETE') {
          throw new ConflictError(
            'Event e-1 has already been reversed',
            'STOCK_EVENT_ALREADY_REVERSED'
          );
        }

        return reply(call);
      },
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '선택 취소' })
      ).getByRole('button', { name: '취소하기' })
    );

    expect(await screen.findByText('0건 취소했어요')).toBeInTheDocument();
    expect(screen.getByText('1개는 못 했어요')).toBeInTheDocument();
    expect(
      screen.getByText(
        '프로 엣지 반영구 디자인 펜슬 · 화이트 · 이미 취소된 기록이에요'
      )
    ).toBeInTheDocument();
  });

  it('입고 회차 기록이라 거절되면 서버 문구를 그대로 보인다', async () => {
    const reply = eventsReply([event()]);

    renderStock(
      (call) => {
        if (call.method === 'DELETE') {
          throw new ConflictError(
            '입고 기록은 입고 화면에서 취소해 주세요',
            'CONFLICT'
          );
        }

        return reply(call);
      },
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '선택 취소' })
      ).getByRole('button', { name: '취소하기' })
    );

    expect(
      await screen.findByText(
        '프로 엣지 반영구 디자인 펜슬 · 화이트 · 입고 기록은 입고 화면에서 취소해 주세요'
      )
    ).toBeInTheDocument();
  });

  it('쪽을 넘기면 고른 기록을 비운다', async () => {
    const { calls } = renderStock(eventsReply([event()], 25), {
      at: '/stock/log',
    });

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));

    expect(screen.getByRole('button', { name: '선택 취소' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '2' }));

    await waitFor(() => expect(listCalls(calls)).toHaveLength(2));

    expect(listCalls(calls)[1].path).toContain('page=2');
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();
  });

  it('새 쪽을 받는 동안에는 고르거나 취소할 수 없다', async () => {
    let release: () => void = () => {};
    const reply = eventsReply([event()], 25);

    renderStock(
      (call) => {
        if (call.path.includes('page=2')) {
          return new Promise((resolve) => {
            release = () => resolve(reply(call));
          });
        }

        return reply(call);
      },
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(screen.getByRole('button', { name: '2' }));

    await waitFor(() =>
      expect(within(rows[1]).getByRole('checkbox')).toBeDisabled()
    );
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();

    release();

    await waitFor(() =>
      expect(within(rows[1]).getByRole('checkbox')).toBeEnabled()
    );
  });

  it('취소가 도는 동안에는 검색과 쪽 이동을 끈다', async () => {
    let finish: () => void = () => {};
    const reply = eventsReply([event()], 25);

    renderStock(
      (call) => {
        if (call.method === 'DELETE') {
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        }

        return reply(call);
      },
      { at: '/stock/log' }
    );

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '선택 취소' })
      ).getByRole('button', { name: '취소하기' })
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '검색' })).toBeDisabled()
    );
    expect(screen.getByRole('button', { name: '2' })).toBeDisabled();

    finish();

    expect(await screen.findByText('1건 취소했어요')).toBeInTheDocument();
  });

  it('다시 찾으면 고른 기록을 비운다', async () => {
    renderStock(eventsReply([event()]), { at: '/stock/log' });

    const rows = await loadedRows();

    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled()
    );
  });

  it('재고 현황 목록으로 돌아간다', async () => {
    const { router } = renderStock(eventsReply([]), { at: '/stock/log' });

    fireEvent.click(
      await screen.findByRole('button', { name: '재고 현황 목록' })
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/stock'));
  });

  describe('입고 줄의 취소', () => {
    const receipt = (over: Partial<StockEventRow> = {}) =>
      event({
        id: 'e-in',
        groupName: '속눈썹 글루',
        skuName: '5ml 블랙',
        quantity: 10,
        reason: 'simple_inbound',
        lineId: 'ln-1',
        source: 'direct',
        ...over,
      });

    function openLog(
      rows: StockEventRow[],
      state: Partial<ReceiptLineState> = {},
      cancel: () => unknown = () => ({ success: true }),
      permissions: WorkPermissions = PERMISSIONS
    ) {
      let left = rows;
      const view = renderStock(
        (call) => {
          if (call.path.startsWith('/inbound/lines/')) {
            return receiptFixture({
              putawayFromOriginQty: 2,
              pendingQty: 8,
              cancelableQty: 8,
              ...state,
            });
          }

          if (call.path === '/inbound/cancel') {
            const answer = cancel();
            left = left.map((row) => ({ ...row, quantity: 7 }));

            return answer;
          }

          return eventsReply(left)(call);
        },
        {
          at: '/stock/log',
          store: createOperationStore(crypto.randomUUID()),
          capabilities: { inboundWorkflowConsistency: true },
          permissions,
        }
      );

      return view;
    }

    const cancelButton = () =>
      screen.findByRole('button', { name: '속눈썹 글루 · 5ml 블랙 입고 취소' });

    it('입고 줄은 체크하지 않고 줄 끝의 취소로 연다. 나머지 줄은 그대로다', async () => {
      openLog([receipt(), event({ id: 'e-2', type: 'adjust' })]);

      const rows = await loadedRows();

      expect(within(rows[1]).getByRole('checkbox')).toBeDisabled();
      expect(within(rows[1]).getByRole('button')).toHaveTextContent('취소');
      expect(within(rows[2]).getByRole('checkbox')).toBeEnabled();
      expect(within(rows[2]).queryByRole('button')).toBeNull();
    });

    it('적은 수량만 취소하고 알린 뒤 목록을 다시 받는다', async () => {
      const { calls } = openLog([receipt()]);

      fireEvent.click(await cancelButton());

      const input = await screen.findByLabelText('취소할 수량');

      expect(input).toHaveValue('8');
      fireEvent.change(input, { target: { value: '3' } });

      const submit = screen.getByRole('button', { name: '취소하기' });

      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          '입고 취소속눈썹 글루 3개'
        )
      );
      expect(
        calls.filter((call) => call.path === '/inbound/cancel')
      ).toMatchObject([{ body: { lineId: 'ln-1', quantity: 3 } }]);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(await screen.findByText('7')).toBeInTheDocument();
    });

    it('조회 권한만 있으면 줄 끝의 취소가 보이지 않는다', async () => {
      openLog([receipt()], {}, undefined, {
        stockAdjust: true,
        inboundShipmentOperate: false,
      });

      const rows = await loadedRows();

      await waitFor(() =>
        expect(within(rows[1]).queryByRole('button')).toBeNull()
      );
      expect(screen.queryByRole('button', { name: /입고 취소/ })).toBeNull();
    });

    it('거절되면 이유를 남기고 목록을 다시 받는다', async () => {
      const { calls } = openLog([receipt()], {}, () => {
        throw new ApiError('x', 409, 'CONFLICT');
      });

      fireEvent.click(await cancelButton());

      const submit = await screen.findByRole('button', { name: '취소하기' });

      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '이 재고를 잡은 주문 때문에 취소하지 못했어요'
      );
      await waitFor(() =>
        expect(listCalls(calls).length).toBeGreaterThanOrEqual(2)
      );
    });

    it('서버가 다른 수량을 취소하면 토스트 대신 경고를 남긴다', async () => {
      renderStock(
        (call) => {
          if (call.path.startsWith('/inbound/lines/')) {
            return receiptFixture({
              source: 'purchase_order',
              cancelableQty: 10,
            });
          }

          if (call.path === '/purchase-orders/receipt-lines/ln-1/cancel') {
            return {
              receiptLineId: 'ln-1',
              poId: 'po',
              skuId: 's1',
              quantity: 10,
            };
          }

          return eventsReply([receipt({ source: 'purchase_order' })])(call);
        },
        {
          at: '/stock/log',
          store: createOperationStore(crypto.randomUUID()),
          capabilities: { inboundWorkflowConsistency: true },
          permissions: PERMISSIONS,
        }
      );

      fireEvent.click(await cancelButton());
      fireEvent.change(await screen.findByLabelText('취소할 수량'), {
        target: { value: '3' },
      });

      const submit = screen.getByRole('button', { name: '취소하기' });

      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '3개를 취소하려 했는데 10개가 취소됐어요. 입고 수량을 확인해 주세요'
      );
      expect(screen.queryByText('입고 취소')).toBeNull();
    });

    it('입고 구분을 안 보내는 옛 서버의 목록에서도 열린다', async () => {
      openLog([receipt({ source: undefined })], {
        source: 'purchase_order',
        putawayFromOriginQty: 0,
        pendingQty: 10,
        cancelableQty: undefined,
      });

      fireEvent.click(await cancelButton());

      expect(await screen.findByLabelText('취소할 수량')).toHaveValue('10');
      expect(
        screen.getByText('취소한 수량은 발주에서 미입고로 돌아가요')
      ).toBeInTheDocument();
    });

    it('옛 서버가 취소된 입고를 함께 보내면 취소를 다시 누를 수 없다', async () => {
      openLog([receipt({ cancelled: true })]);

      const rows = await loadedRows();

      expect(within(rows[1]).getByText('취소됨')).toBeInTheDocument();
      expect(within(rows[1]).queryByRole('button')).toBeNull();
    });
  });

  it('마지막 쪽의 기록이 모두 사라지면 남은 마지막 쪽을 보인다', async () => {
    let gone = false;
    const { calls } = renderStock(
      (call) => {
        if (call.method === 'DELETE') {
          gone = true;

          return undefined;
        }

        if (call.path.includes('page=2')) {
          return { data: gone ? [] : [event()], total: gone ? 20 : 21 };
        }

        return eventsReply([event({ id: 'e-0' })], gone ? 20 : 21)(call);
      },
      { at: '/stock/log' }
    );

    await loadedRows();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(listCalls(calls)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '선택 취소' }));
    fireEvent.click(await screen.findByRole('button', { name: '취소하기' }));

    await screen.findByText('1건 취소했어요');
    await waitFor(() =>
      expect(listCalls(calls).at(-1)?.path).toContain('page=1')
    );
    expect(await screen.findByRole('checkbox')).toBeInTheDocument();
  });
});
