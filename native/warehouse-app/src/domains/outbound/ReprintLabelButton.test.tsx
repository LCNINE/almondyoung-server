import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../../app/session-context';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import { ConflictError, type ApiClient } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import {
  LABEL_PRINTER_KEY,
  PrinterError,
} from '../../core/hardware/print/labelPrinter';
import { ReprintLabelButton } from './ReprintLabelButton';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

function mount(opts: {
  respond: (path: string) => Promise<unknown>;
  print?: (target: string, text: string) => Promise<void>;
  printer?: string | null;
}) {
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const client: ApiClient = {
    request: (async (o: { path: string; body?: unknown }) => {
      paths.push(o.path);
      if (o.path.endsWith('/label-prints')) {
        bodies.push(o.body);
        return undefined;
      }
      return opts.respond(o.path);
    }) as unknown as ApiClient['request'],
  };
  const prefs = createMemoryPrefs(
    opts.printer === null
      ? {}
      : { [LABEL_PRINTER_KEY]: opts.printer ?? 'spooler://XP' }
  );
  const print = vi.fn(opts.print ?? (async () => {}));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={new QueryClient()}>
        <ApiClientProvider client={client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  render(<ReprintLabelButton shipmentId="s-1" prefs={prefs} print={print} />, {
    wrapper,
  });
  return { paths, print, bodies };
}

const label = {
  waybillId: 'w',
  trackingNo: 'T-1',
  format: 'zpl',
  data: '^XA^XZ',
  pages: 1,
  fingerprint: 'f'.repeat(64),
  revision: 1,
};

describe('ReprintLabelButton', () => {
  it('라벨을 받아 설정된 프린터로 보낸다', async () => {
    const { paths, print } = mount({ respond: async () => label });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    expect(await screen.findByRole('status')).toHaveTextContent('T-1');
    expect(paths).toEqual([
      '/shipments/s-1/waybill/label',
      '/shipments/s-1/waybill/label-prints',
    ]);
    expect(print).toHaveBeenCalledWith('spooler://XP', '^XA^XZ');
  });

  it('인쇄 뒤 지문으로 출력을 확인하고, 2판 이상이면 판차를 보인다', async () => {
    const { bodies } = mount({
      respond: async () => ({ ...label, revision: 2 }),
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    const status = await screen.findByRole('status');

    expect(status).toHaveTextContent('송장을 프린터로 보냈어요 (T-1 · 2판).');
    expect(status).toHaveTextContent(
      '종이가 나왔는지는 앱이 알 수 없어요. 프린터에서 나왔는지 확인해 주세요.'
    );
    expect(status).not.toHaveTextContent('인쇄했어요');
    expect(bodies).toEqual([{ fingerprint: 'f'.repeat(64) }]);
  });

  it('409 는 현장 문구로', async () => {
    mount({
      respond: async () => {
        throw new ConflictError('WAYBILL_STALE: waybill w changed', 'CONFLICT');
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '재발급을 요청해 주세요'
    );
  });

  it('프린터 실패는 현장 문장만 보이고 원문은 보이지 않는다', async () => {
    mount({
      respond: async () => label,
      print: async () => {
        throw new PrinterError('OpenPrinterW failed: 1801');
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('프린터로 보내지 못했어요');
    expect(alert).toHaveTextContent(
      '이 이름의 프린터를 Windows 에서 찾지 못했어요'
    );
    expect(alert).not.toHaveTextContent('OpenPrinterW');
  });

  it('보내다 끊기면 종이를 먼저 확인하라고 안내한다', async () => {
    mount({
      respond: async () => label,
      print: async () => {
        throw new PrinterError('write to 192.0.2.1:9100 failed: broken pipe');
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));

    const alert = await screen.findByRole('alert');

    expect(alert).toHaveTextContent('일부가 나왔을 수 있으니 종이를 먼저 확인');
    expect(alert).not.toHaveTextContent('broken pipe');
  });

  it('드라이버가 거절하면 원문 없이 사유만 보인다', async () => {
    mount({
      respond: async () => label,
      print: async () => {
        throw new PrinterError(
          'printer paper too small: 800x400, label 800x984'
        );
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('드라이버의 용지가 송장보다 작아요');
    expect(alert).not.toHaveTextContent('printer paper');
  });

  it('프린터 미설정이면 API 를 부르지 않고 안내한다', async () => {
    const { paths } = mount({ respond: async () => label, printer: null });
    await userEvent.click(screen.getByRole('button', { name: '송장 재출력' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      '설정에서 지정해 주세요'
    );
    expect(paths).toEqual([]);
  });

  it('인쇄 중 연타해도 한 번만 부른다', async () => {
    let release: (v: unknown) => void = () => {};
    const { paths } = mount({
      respond: () => new Promise((resolve) => (release = resolve)),
    });
    const button = screen.getByRole('button', { name: '송장 재출력' });
    await userEvent.click(button);
    await userEvent.click(button);
    release(label);
    expect(await screen.findByRole('status')).toHaveTextContent('T-1');
    expect(paths.filter((p) => p.endsWith('/waybill/label'))).toHaveLength(1);
  });
});
