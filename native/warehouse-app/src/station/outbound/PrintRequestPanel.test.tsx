import 'fake-indexeddb/auto';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '../../core/data/httpClient';
import {
  PRINTER_FAILURE_MESSAGE,
  PrinterError,
  type PrintRaw,
} from '../../core/hardware/print/labelPrinter';
import type { PrintRequest } from '../../domains/outbound/printRequests';
import {
  BOX1,
  scan,
  setupInspection,
  stationPrefs,
} from './__fixtures__/renderStation';

const REQUEST: PrintRequest = {
  id: 'pr-1',
  shipmentId: BOX1.shipmentId,
  trackingNo: BOX1.trackingNo,
  requestedAt: '2026-10-02T05:00:00.000Z',
  attempts: 0,
  lastAttemptAt: null,
};
const PRESSED = {
  ...REQUEST,
  attempts: 1,
  lastAttemptAt: '2026-10-02T05:05:00.000Z',
};

const REFILL = {
  shipmentId: 's-9',
  trackingNo: '421033881931',
  recipientMasked: '최*아',
  items: [],
};

async function open(
  requests: PrintRequest[],
  opts: Parameters<typeof setupInspection>[0] = {}
) {
  const view = await setupInspection(opts);
  view.server.config.printRequests = requests;
  await act(() =>
    view.queryClient.refetchQueries({ queryKey: ['waybill-print-requests'] })
  );
  const panel = await screen.findByRole('region', { name: 'CS 출력 요청' });
  const writes = () =>
    view.server.requests
      .filter(
        (r) => r.method === 'POST' && /print-requests|label-prints/.test(r.path)
      )
      .map((r) => ({ path: r.path, body: r.body }));
  const click = (name: string) =>
    fireEvent.click(within(panel).getByRole('button', { name }));

  return { ...view, panel, writes, click };
}

const primaryOf = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole('button')
    .filter((button) => button.dataset.primary === 'true')
    .map((button) => button.textContent);

describe('CS 출력 요청', () => {
  it('없으면 그리지 않는다', async () => {
    const { server } = await setupInspection();
    await waitFor(() =>
      expect(
        server.requests.some((r) =>
          r.path.startsWith('/waybill-print-requests/open')
        )
      ).toBe(true)
    );
    expect(screen.queryByRole('region', { name: 'CS 출력 요청' })).toBeNull();
  });

  it('누르면 시작을 남기고 프린터로 보낸 뒤, 종이를 본 사람이 닫는다', async () => {
    const order: string[] = [];
    const print = vi.fn<PrintRaw>(async () => void order.push('print'));
    const { panel, writes, click, server } = await open([REQUEST], { print });
    server.config.beforeReply = (req) => {
      if (req.method === 'POST') order.push(req.path.split('/').at(-1) ?? '');
    };
    expect(within(panel).queryByText('종이 나왔어요')).toBeNull();

    click('송장 출력');
    await within(panel).findByRole('button', { name: '종이 나왔어요' });
    expect(order).toEqual(['start', 'print', 'label-prints']);
    expect(panel).toHaveTextContent(
      '프린터에 종이가 나왔는지 먼저 확인해 주세요'
    );

    await waitFor(() =>
      expect(
        within(panel).getByRole('button', { name: '종이 나왔어요' })
      ).toBeEnabled()
    );
    click('종이 나왔어요');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'CS 출력 요청' })).toBeNull()
    );
    expect(writes().at(-1)).toEqual({
      path: '/waybill-print-requests/pr-1/finish',
      body: { attempts: 1, outcome: 'printed' },
    });
  });

  it('이미 누른 요청은 누른 시각과 확인할 일을 먼저 보인다', async () => {
    const { panel } = await open([PRESSED]);
    expect(panel).toHaveTextContent(/14:05에 출력을 눌렀어요/);
    expect(
      within(panel).getByRole('button', { name: '다시 출력' })
    ).toBeEnabled();
  });

  it('그사이 다른 사람이 눌렀으면 종이를 뽑지 않고 새 상태를 보인다', async () => {
    const { panel, print, server, click } = await open([REQUEST]);
    server.config.printRequests = [PRESSED];
    click('송장 출력');
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      '그사이 출력을 누른 기록이 있어요'
    );
    expect(print).not.toHaveBeenCalled();
    expect(
      await within(panel).findByRole('button', { name: '다시 출력' })
    ).toBeInTheDocument();
    expect(primaryOf(panel)).toEqual(['종이 나왔어요']);
  });

  it('시작 응답을 잃으면 프린터로 보내지 않는다', async () => {
    const { panel, print, server, click } = await open([REQUEST]);
    server.config.beforeReply = (req) => {
      if (req.path.endsWith('/start')) throw new NetworkError('timeout');
    };
    click('송장 출력');
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      '프린터로 보내지 않았어요'
    );
    expect(print).not.toHaveBeenCalled();
  });

  it('라벨을 못 받거나 프린터가 없으면 누른 기록을 남기지 않는다', async () => {
    const { panel, writes, server, click } = await open([REQUEST]);
    server.config.beforeReply = (req) => {
      if (req.path.includes('/waybill/label')) throw new ApiError('x', 503);
    };
    click('송장 출력');
    await within(panel).findByRole('alert');
    expect(writes()).toEqual([]);
  });

  it('프린터가 설정되지 않았으면 서버에 아무것도 보내지 않는다', async () => {
    const { panel, writes, click } = await open([REQUEST], {
      prefs: stationPrefs({}, false),
    });
    click('송장 출력');
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      '송장 프린터가 설정되지 않았어요'
    );
    expect(writes()).toEqual([]);
  });

  it('프린터가 실패하면 다시 출력할 수 있다', async () => {
    const print = vi.fn<PrintRaw>(async () => {
      throw new PrinterError('offline');
    });
    const { panel, click } = await open([REQUEST], { print });
    click('송장 출력');
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      PRINTER_FAILURE_MESSAGE
    );
    await waitFor(() =>
      expect(
        within(panel).getByRole('button', { name: '다시 출력' })
      ).toBeEnabled()
    );
    expect(primaryOf(panel)).toEqual(['다시 출력']);
    expect(
      within(panel).getByRole('button', { name: '종이 나왔어요' })
    ).toBeEnabled();
  });

  it('출력 확인을 저장하지 못한 종이로는 닫지 못하게 한다', async () => {
    const { panel, server, click } = await open([REQUEST]);
    server.config.beforeReply = (req) => {
      if (req.path.endsWith('/label-prints')) throw new ApiError('x', 503);
    };
    click('송장 출력');
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      '다시 인쇄해 주세요'
    );
    await within(panel).findByRole('button', { name: '다시 출력' });
    expect(within(panel).queryByText('종이 나왔어요')).toBeNull();
  });

  it('같은 틱에 연달아 눌러도 시작은 한 번만 보낸다', async () => {
    const { panel, print, writes } = await open([REQUEST]);
    const button = within(panel).getByRole('button', { name: '송장 출력' });
    act(() => {
      button.click();
      button.click();
    });
    await within(panel).findByRole('button', { name: '종이 나왔어요' });
    expect(writes().filter((w) => w.path.endsWith('/start'))).toHaveLength(1);
    expect(within(panel).queryByRole('alert')).toBeNull();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('지금 쓸 송장이 없으면 출력은 없고 닫을 수만 있다', async () => {
    const { panel, writes, click } = await open([
      { ...REQUEST, trackingNo: null },
    ]);
    expect(
      within(panel).queryByRole('button', { name: '송장 출력' })
    ).toBeNull();
    click('안 뽑고 닫기');
    await waitFor(() =>
      expect(writes().at(-1)?.body).toEqual({
        attempts: 0,
        outcome: 'not_printed',
      })
    );
  });

  it('조회가 실패하면 숨기지 않고 알리고, 다른 먼저 볼 일은 남긴다', async () => {
    const { server, queryClient } = await setupInspection({
      refills: [REFILL],
    });
    server.config.printRequestsFail = true;
    await act(() =>
      queryClient.resetQueries({ queryKey: ['waybill-print-requests'] })
    );
    const panel = await screen.findByRole('region', { name: 'CS 출력 요청' });
    expect(within(panel).getByRole('alert')).toHaveTextContent(
      'CS 출력 요청을 불러오지 못했어요'
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /먼저 볼 것 2/ })
    );
    expect(
      await screen.findByText('모자란 상품 채우기 1건')
    ).toBeInTheDocument();
    expect(
      screen.getByText('CS 출력 요청을 확인하지 못했어요')
    ).toBeInTheDocument();

    let release = () => {};
    server.config.beforeReply = (req) =>
      req.path.startsWith('/waybill-print-requests/open')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    fireEvent.click(within(panel).getByRole('button', { name: '다시 확인' }));
    await within(panel).findByRole('button', { name: '확인하는 중…' });
    expect(screen.getByText('모자란 상품 채우기 1건')).toBeInTheDocument();
    server.config.printRequestsFail = false;
    release();
    await waitFor(() =>
      expect(screen.queryByText('CS 출력 요청을 확인하지 못했어요')).toBeNull()
    );
  });

  it('버튼을 누른 뒤에도 송장 스캔이 그대로 상자를 연다', async () => {
    const { panel, print } = await open([REQUEST]);
    const button = within(panel).getByRole('button', { name: '송장 출력' });
    expect(button).toHaveAttribute('tabindex', '-1');
    expect(fireEvent.mouseDown(button)).toBe(false);
    scan(BOX1.trackingNo);
    await waitFor(() =>
      expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
    );
    expect(print).not.toHaveBeenCalled();
  });
});
