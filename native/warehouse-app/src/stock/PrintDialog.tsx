import { Select } from '../core/design/Select';
import { useState } from 'react';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { DevicePrefs } from '../core/data/devicePrefs';
import {
  NO_LABEL_PRINTER_MESSAGE,
  PRINTER_FAILURE_MESSAGE,
  type PrintRaw,
} from '../core/hardware/print/labelPrinter';
import { fetchSkuLabels } from '../domains/labels/labelApi';
import { SkuLabelSizeSetting } from '../domains/labels/SkuLabelSizeSetting';
import {
  readSkuLabelSize,
  usePrintLabels,
} from '../domains/labels/usePrintLabels';
import { SCANNED_INTO_QTY, scannedIntoQty, stockErrorText } from './api';
import { UNSUPPORTED } from './StockMenus';
import { FormRow, StockWindow } from './StockWindow';
import type { StockGroup, StockSku } from './types';

const digits = (v: string) => v.replace(/[^0-9]/g, '');

export function PrintDialog({
  picked,
  prefs,
  print,
  onClose,
  onDone,
}: {
  picked: Array<{ group: StockGroup; sku: StockSku }>;
  prefs: DevicePrefs;
  print?: PrintRaw;
  onClose(): void;
  onDone(message: string): void;
}) {
  const api = useApiClient();
  const { run, busy } = usePrintLabels(prefs, print);
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [all, setAll] = useState('1');
  const [error, setError] = useState('');
  const [setting, setSetting] = useState(false);

  const save = async () => {
    const items = picked
      .map(({ sku }) => ({
        skuId: sku.skuId,
        copies: Number(copies[sku.skuId] ?? 1),
      }))
      .filter((i) => i.copies > 0);

    if (Object.values(copies).some(scannedIntoQty))
      return setError(SCANNED_INTO_QTY);
    if (!items.length) return setError('인쇄수량을 넣어 주세요');

    try {
      const result = await run(() =>
        fetchSkuLabels(api, { size: readSkuLabelSize(prefs), items })
      );

      if (result.kind === 'sent')
        onDone(`바코드 ${result.labels}장을 인쇄했어요`);
      else if (result.kind === 'no-printer') setError(NO_LABEL_PRINTER_MESSAGE);
      else if (result.kind === 'printer-error')
        setError(PRINTER_FAILURE_MESSAGE);
      else if (result.kind === 'nothing') setError('찍을 라벨이 없어요');
    } catch (err) {
      setError(stockErrorText(err));
    }
  };

  return (
    <>
      <StockWindow
        title="바코드 인쇄"
        size="w2"
        onClose={onClose}
        error={error}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setSetting(true)}
            >
              인쇄 환경설정
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={onClose}>
              닫기
            </button>
            <button
              type="button"
              className="btn dark"
              disabled={busy}
              onClick={() => void save()}
            >
              인쇄하기
            </button>
          </>
        }
      >
        <div className="wbox">
          <FormRow label="양식">
            <Select
              label="양식"
              value="기본"
              options={['기본']}
              onChange={() => {}}
              disabled
              title={UNSUPPORTED}
            />
          </FormRow>
          <FormRow label="시작위치">
            <Select
              label="시작위치"
              value="1"
              options={['1']}
              onChange={() => {}}
              disabled
              title={UNSUPPORTED}
            />
          </FormRow>
          <FormRow label="창고">
            <Select
              label="창고"
              value="지금 창고"
              options={['지금 창고']}
              onChange={() => {}}
              disabled
              title={UNSUPPORTED}
            />
          </FormRow>
          <FormRow label="인쇄수량">
            <input
              className="qty"
              aria-label="전체 인쇄수량"
              inputMode="numeric"
              value={all}
              onChange={(e) => setAll(digits(e.target.value))}
            />
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                setCopies(
                  Object.fromEntries(picked.map(({ sku }) => [sku.skuId, all]))
                )
              }
            >
              전체적용
            </button>
          </FormRow>
        </div>
        <div className="wbox">
          <table>
            <thead>
              <tr>
                <th scope="col">상품명</th>
                <th scope="col">옵션명</th>
                <th scope="col">상품코드</th>
                <th scope="col" className="n">
                  인쇄수량
                </th>
              </tr>
            </thead>
            <tbody>
              {picked.map(({ group, sku }) => (
                <tr key={sku.skuId}>
                  <td>{group.groupName}</td>
                  <td>{sku.skuName}</td>
                  <td className="code">{sku.skuCode}</td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${sku.skuName} 인쇄수량`}
                      value={copies[sku.skuId] ?? '1'}
                      onChange={(e) =>
                        setCopies({
                          ...copies,
                          [sku.skuId]: digits(e.target.value),
                        })
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </StockWindow>
      {setting && (
        <LabelSettingWindow prefs={prefs} onClose={() => setSetting(false)} />
      )}
    </>
  );
}

export function LabelSettingWindow({
  prefs,
  onClose,
}: {
  prefs: DevicePrefs;
  onClose(): void;
}) {
  return (
    <StockWindow
      title="바코드인쇄 환경설정"
      size="w1"
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          닫기
        </button>
      }
    >
      <div className="wbox">
        <SkuLabelSizeSetting prefs={prefs} />
      </div>
    </StockWindow>
  );
}
