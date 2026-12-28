import { useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { TodayPutaway } from '../../domains/inbound/types';
import {
  renderStation,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { TodayPutaways } from './TodayPutaways';

const row = (extra: Partial<TodayPutaway>): TodayPutaway => ({
  workLogId: 'log-1',
  at: '2026-12-14T00:40:00.000Z',
  lineId: 'l-1',
  skuId: 's1',
  skuName: '퍼마블렌드 브라운',
  skuCode: 'PB-15',
  quantity: 2,
  toLocationId: 'loc-1',
  toLocationCode: 'A-03-02',
  shelfInput: 'scan',
  canceled: false,
  canCancel: true,
  ...extra,
});

function setup(
  cancel: (
    markCanceled: () => void,
    clear: () => void
  ) => Promise<unknown> = async (markCanceled) => {
    markCanceled();

    return { success: true };
  }
) {
  let items = [
    row({}),
    row({
      workLogId: 'log-2',
      skuName: '니들 카트리지',
      canceled: true,
      canCancel: false,
    }),
    row({
      workLogId: 'log-3',
      skuName: '아이패치',
      shelfInput: 'picked',
      canCancel: false,
    }),
  ];
  const cancels: unknown[] = [];
  const client: ApiClient = {
    request: (async (o: { path: string; body?: unknown }) => {
      if (o.path.startsWith('/inbound/putaway/today')) return { items };
      if (o.path === '/inbound/putaway/cancel') {
        cancels.push(o.body);
        return cancel(
          () => {
            items = items.map((item) =>
              item.workLogId === 'log-1'
                ? { ...item, canceled: true, canCancel: false }
                : item
            );
          },
          () => {
            items = [];
          }
        );
      }
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  const Page = () => {
    const [warehouseId, setWarehouseId] = useState('w-1');

    return (
      <>
        <button type="button" onClick={() => setWarehouseId('w-2')}>
          창고 바꾸기
        </button>
        <TodayPutaways warehouseId={warehouseId} />
      </>
    );
  };
  renderStation(Page, {
    runtime,
    prefs: stationPrefs(),
    path: '/putaway',
  });

  return { cancels };
}

const item = (name: string) =>
  screen.getByRole('listitem', { name: new RegExp(name) });

describe('TodayPutaways', () => {
  it('취소된 줄은 취소됨으로, 취소할 수 없는 줄은 버튼 없이 보인다', async () => {
    setup();
    await screen.findByText('오늘 적치한 것');

    expect(
      within(item('니들 카트리지')).getByText('취소됨')
    ).toBeInTheDocument();
    expect(
      within(item('니들 카트리지')).queryByRole('button', { name: '적치 취소' })
    ).toBeNull();
    expect(
      within(item('아이패치')).queryByRole('button', { name: '적치 취소' })
    ).toBeNull();
    expect(within(item('아이패치')).getByText(/직접 고름/)).toBeInTheDocument();
  });

  it('적치 취소는 물건을 입고존에 다시 놓았는지 묻고, 확인하면 취소한다', async () => {
    const { cancels } = setup();
    await screen.findByText('오늘 적치한 것');

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    expect(
      screen.getByText('A-03-02에서 2개를 꺼내 입고존에 다시 놓았나요?')
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '아니요' }));
    expect(screen.queryByText(/다시 놓았나요/)).toBeNull();

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '적치 취소',
      })
    );

    await waitFor(() =>
      expect(cancels).toEqual([expect.objectContaining({ workLogId: 'log-1' })])
    );
    await waitFor(() =>
      expect(within(item('퍼마블렌드')).getByText('취소됨')).toBeInTheDocument()
    );
  });

  it('선반 잔량이 모자라 거절되면 사유를 보여 준다', async () => {
    setup(async () => {
      throw new ApiError('POST /inbound/putaway/cancel → 409', 409, 'CONFLICT');
    });
    await screen.findByText('오늘 적치한 것');

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '적치 취소',
      })
    );

    expect(
      await screen.findByText(
        '선반에 남은 수량이 모자라요. 이미 출고했거나 옮긴 물건이에요'
      )
    ).toBeInTheDocument();
  });

  it('자정이 지나 목록이 비어도 재고 이동으로 옮기라고 알려 준다', async () => {
    setup(async (_markCanceled, clear) => {
      clear();
      throw new ApiError(
        'POST /inbound/putaway/cancel → 400',
        400,
        'BAD_REQUEST'
      );
    });
    await screen.findByText('오늘 적치한 것');

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '적치 취소',
      })
    );

    expect(
      await screen.findByText(
        '적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('창고를 바꾸면 앞 창고의 안내를 지운다', async () => {
    setup(async () => {
      throw new ApiError('POST /inbound/putaway/cancel → 409', 409, 'CONFLICT');
    });
    await screen.findByText('오늘 적치한 것');

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '적치 취소',
      })
    );
    await screen.findByText(/선반에 남은 수량이 모자라요/);
    await userEvent.click(screen.getByRole('button', { name: '창고 바꾸기' }));

    await screen.findByText('오늘 적치한 것');
    expect(screen.queryByText(/선반에 남은 수량이 모자라요/)).toBeNull();
  });

  it('창고를 바꾸면 확인 중이던 적치를 닫는다', async () => {
    setup();
    await screen.findByText('오늘 적치한 것');
    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '창고 바꾸기' }));

    await screen.findByText('오늘 적치한 것');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('다른 기기가 먼저 취소했으면 이미 취소했다고 알려 준다', async () => {
    setup(async (markCanceled) => {
      markCanceled();
      throw new ApiError('POST /inbound/putaway/cancel → 409', 409, 'CONFLICT');
    });
    await screen.findByText('오늘 적치한 것');

    await userEvent.click(
      within(item('퍼마블렌드')).getByRole('button', { name: '적치 취소' })
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: '적치 취소',
      })
    );

    expect(await screen.findByText('이미 취소한 적치예요')).toBeInTheDocument();
  });
});
