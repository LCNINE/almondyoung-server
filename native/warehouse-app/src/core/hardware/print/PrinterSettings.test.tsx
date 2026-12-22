import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryPrefs } from '../../data/devicePrefs';
import {
  BARCODE_LABEL_PRINTER_KEY,
  LABEL_PRINTER_KEY,
  PrinterError,
} from './labelPrinter';
import { PrinterSettings } from './PrinterSettings';

describe('PrinterSettings 송장 칸', () => {
  it('저장된 이름을 입력칸에 보여준다', () => {
    const prefs = createMemoryPrefs({
      [LABEL_PRINTER_KEY]: 'spooler://XP-DT108B',
    });
    render(<PrinterSettings slot="waybill" prefs={prefs} print={vi.fn()} />);
    expect(screen.getByLabelText('송장 프린터 이름')).toHaveValue('XP-DT108B');
  });

  it('저장하면 spooler:// target 으로 남는다', async () => {
    const prefs = createMemoryPrefs();
    render(<PrinterSettings slot="waybill" prefs={prefs} print={vi.fn()} />);
    await userEvent.type(
      screen.getByLabelText('송장 프린터 이름'),
      'XP-DT108B'
    );
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 저장' })
    );
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP-DT108B');
    expect(screen.getByRole('status')).toHaveTextContent('저장했어요');
  });

  it('테스트 인쇄는 입력값을 저장하고 그 target 으로 ZPL 을 보낸다', async () => {
    const prefs = createMemoryPrefs();
    const print = vi.fn(async () => {});
    render(<PrinterSettings slot="waybill" prefs={prefs} print={print} />);
    await userEvent.type(screen.getByLabelText('송장 프린터 이름'), 'XP');
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP');
    expect(print).toHaveBeenCalledTimes(1);
    const [target, text] = print.mock.calls[0] as unknown as [string, string];
    expect(target).toBe('spooler://XP');
    expect(text.startsWith('^XA')).toBe(true);
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('테스트를 보냈어요');
    expect(status).toHaveTextContent('종이가 나왔는지는 앱이 알 수 없어요');
  });

  it('이름 없이 테스트 인쇄하면 안내만 한다', async () => {
    const print = vi.fn(async () => {});
    render(
      <PrinterSettings
        slot="waybill"
        prefs={createMemoryPrefs()}
        print={print}
      />
    );
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    expect(print).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '송장 프린터가 설정되지 않았어요'
    );
  });

  it('프린터 실패는 현장 문장만 보이고 원문은 화면에 없다', async () => {
    const print = vi.fn(async () => {
      throw new PrinterError("cannot open printer 'WRONG': 1801");
    });
    render(
      <PrinterSettings
        slot="waybill"
        prefs={createMemoryPrefs()}
        print={print}
      />
    );
    await userEvent.type(screen.getByLabelText('송장 프린터 이름'), 'WRONG');
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('프린터로 보내지 못했어요');
    expect(alert).toHaveTextContent('프린터를 Windows 에서 찾지 못했어요');
    expect(alert).not.toHaveTextContent('cannot open printer');
  });

  it('같은 틱에 두 번 눌러도 테스트 라벨은 한 장만 보낸다', async () => {
    let release: () => void = () => {};
    const print = vi.fn(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
    render(<PrinterSettings slot="waybill" prefs={prefs} print={print} />);
    const button = screen.getByRole('button', {
      name: '송장 프린터 테스트 인쇄',
    });
    // 한 act 안에서 연달아 누르면 busy state 가 반영되기 전이라 disabled 로는 못 막는다.
    await act(async () => {
      button.click();
      button.click();
    });
    release();
    expect(await screen.findByRole('status')).toHaveTextContent(
      '테스트를 보냈어요'
    );
    expect(print).toHaveBeenCalledTimes(1);
  });
});

describe('PrinterSettings 라벨 칸·두 절', () => {
  it('라벨 칸은 자기 키에만 저장하고 송장 키는 건드리지 않는다', async () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
    render(<PrinterSettings slot="label" prefs={prefs} print={vi.fn()} />);
    await userEvent.type(screen.getByLabelText('라벨 프린터 이름'), 'TX400');
    await userEvent.click(
      screen.getByRole('button', { name: '라벨 프린터 저장' })
    );
    expect(prefs.get(BARCODE_LABEL_PRINTER_KEY)).toBe('spooler://TX400');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP');
  });

  it('라벨 칸 테스트 인쇄는 50x30 ZPL 을 라벨 대상으로 보낸다', async () => {
    const prefs = createMemoryPrefs({
      [BARCODE_LABEL_PRINTER_KEY]: 'spooler://TX400',
    });
    const print = vi.fn(async () => {});
    render(<PrinterSettings slot="label" prefs={prefs} print={print} />);
    await userEvent.click(
      screen.getByRole('button', { name: '라벨 프린터 테스트 인쇄' })
    );
    const [target, text] = print.mock.calls[0] as unknown as [string, string];
    expect(target).toBe('spooler://TX400');
    expect(text).toContain('^PW400');
    expect(text).toContain('^LL240');
  });

  it('칸이 비면 라벨 문구를 보인다', async () => {
    render(
      <PrinterSettings
        slot="label"
        prefs={createMemoryPrefs()}
        print={vi.fn()}
      />
    );
    await userEvent.click(
      screen.getByRole('button', { name: '라벨 프린터 테스트 인쇄' })
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      '라벨 프린터가 설정되지 않았어요'
    );
  });

  it('두 절의 테스트 인쇄는 각자 자기 칸 대상으로만 간다', async () => {
    const prefs = createMemoryPrefs({
      [LABEL_PRINTER_KEY]: 'spooler://WAY',
      [BARCODE_LABEL_PRINTER_KEY]: 'spooler://LBL',
    });
    const printWay = vi.fn(async (_target: string, _text: string) => {});
    const printLbl = vi.fn(async (_target: string, _text: string) => {});
    render(
      <>
        <PrinterSettings slot="waybill" prefs={prefs} print={printWay} />
        <PrinterSettings slot="label" prefs={prefs} print={printLbl} />
      </>
    );
    await userEvent.click(
      screen.getByRole('button', { name: '라벨 프린터 테스트 인쇄' })
    );
    expect(printLbl.mock.calls[0]?.[0]).toBe('spooler://LBL');
    expect(printWay).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    expect(printWay.mock.calls[0]?.[0]).toBe('spooler://WAY');
    expect(printLbl).toHaveBeenCalledTimes(1);
  });
});

describe('인쇄 방식', () => {
  const mode = () => screen.getByLabelText('송장 프린터 인쇄 방식');
  const pickDriver = async () => {
    await userEvent.click(mode());
    await userEvent.click(
      screen.getByRole('option', { name: /윈도우 드라이버/ })
    );
  };

  it('송장 칸에만 있고 처음은 지금 방식이다', () => {
    const { unmount } = render(
      <PrinterSettings
        slot="waybill"
        prefs={createMemoryPrefs()}
        print={vi.fn()}
      />
    );
    expect(mode()).toHaveTextContent('지금 방식(ZPL)');
    unmount();
    render(
      <PrinterSettings
        slot="label"
        prefs={createMemoryPrefs()}
        print={vi.fn()}
      />
    );
    expect(screen.queryByLabelText(/인쇄 방식/)).toBeNull();
  });

  it('드라이버를 골라 저장하면 driver:// 로 남는다', async () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
    render(<PrinterSettings slot="waybill" prefs={prefs} print={vi.fn()} />);
    await pickDriver();
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 저장' })
    );
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('driver://XP');
  });

  it('이름만 고쳐 저장해도 고른 방식이 남는다', async () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'driver://XP' });
    render(<PrinterSettings slot="waybill" prefs={prefs} print={vi.fn()} />);
    expect(mode()).toHaveTextContent('윈도우 드라이버');
    expect(screen.getByLabelText('송장 프린터 이름')).toHaveValue('XP');
    await userEvent.type(screen.getByLabelText('송장 프린터 이름'), '2');
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 저장' })
    );
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('driver://XP2');
  });

  it.each(['tcp://10.0.0.5', 'driver://tcp://10.0.0.5'])(
    '네트워크 주소(%s)에 드라이버를 고르면 저장하지 않고 알린다',
    async (address) => {
      const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
      const print = vi.fn();
      render(<PrinterSettings slot="waybill" prefs={prefs} print={print} />);
      await userEvent.clear(screen.getByLabelText('송장 프린터 이름'));
      await userEvent.type(screen.getByLabelText('송장 프린터 이름'), address);
      await pickDriver();
      for (const name of ['송장 프린터 저장', '송장 프린터 테스트 인쇄']) {
        await userEvent.click(screen.getByRole('button', { name }));
        expect(screen.getByRole('alert')).toHaveTextContent(
          '네트워크 주소는 지금 방식(ZPL)으로만 쓸 수 있어요.'
        );
      }
      expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP');
      expect(print).not.toHaveBeenCalled();
    }
  );

  it('드라이버 테스트 인쇄는 시험 그림을 보낸다', async () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'driver://XP' });
    const print = vi.fn(async () => {});
    render(<PrinterSettings slot="waybill" prefs={prefs} print={print} />);
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    const [target, data] = print.mock.calls[0] as unknown as [string, string];
    expect(target).toBe('driver://XP');
    expect(atob(data).startsWith('BM')).toBe(true);
  });

  it('드라이버가 거절하면 전원·연결이 아니라 거절 사유만 알린다', async () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'driver://XP' });
    const print = vi.fn(async () => {
      throw new PrinterError('printer paper too small: 800x400, label 800x984');
    });
    render(<PrinterSettings slot="waybill" prefs={prefs} print={print} />);
    await userEvent.click(
      screen.getByRole('button', { name: '송장 프린터 테스트 인쇄' })
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      /^드라이버의 용지가 송장보다 작아요\. 프린터 기본 설정에서 용지 크기를 확인해 주세요\.$/
    );
  });
});
