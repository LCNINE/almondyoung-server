'use client';

import { useRef, useState } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import type { ManualOrderVendor } from '@/lib/api/domains/orders/order-inputs.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import {
  useManualOrderVendors,
  useSaveOrderColumnMapping,
} from '@/lib/services/orders/order-inputs';
import { cn } from '@/lib/utils/ui';
import { LoadFailed } from '../input-ui';
import { readSheet, SheetReadError } from '../upload/read-sheet';
import {
  COLUMN_ORDER,
  columnIndex,
  columnLetter,
  guessColumns,
  isRequiredColumn,
  mappingOf,
  ORDER_COLUMN_LABEL,
  sampleOf,
  type DraftColumns,
} from './columns';

const LETTERS = Array.from({ length: 78 }, (_, i) => columnLetter(i));
const MAX_HEADER_ROW = 1000;

/** 주문서 열 설정 */
export function ColumnMappingDialog({
  initialVendorId,
  onClose,
}: {
  initialVendorId: string;
  onClose: () => void;
}) {
  const vendors = useManualOrderVendors();
  const [vendorId, setVendorId] = useState(initialVendorId);
  const [saving, setSaving] = useState(false);
  const list = (vendors.data ?? []).filter(
    (vendor) => vendor.isActive || vendor.id === vendorId
  );
  const current = list.find((vendor) => vendor.id === vendorId) ?? list[0];

  return (
    <ListDialog
      title="주문서 열 설정"
      className="sm:max-w-[900px]"
      locked={saving}
      onClose={onClose}
    >
      <Notice tone="danger" title="주의사항">
        <NoticeLine>
          발주서 양식이 여기 설정과 다르면 주문을 가져올 수 없습니다.
        </NoticeLine>
        <NoticeLine>자동 수집 판매처는 설정하지 않아도 됩니다.</NoticeLine>
      </Notice>

      {vendors.isError && (
        <LoadFailed
          message="판매처를 불러오지 못했습니다."
          onRetry={() => void vendors.refetch()}
        />
      )}
      {vendors.isPending && <p className="py-6 text-center">불러오는 중</p>}
      {vendors.isSuccess && list.length === 0 && (
        <p className="py-6 text-center">판매처를 먼저 추가해 주세요.</p>
      )}
      {current && (
        <div className="grid items-start gap-[18px] md:grid-cols-[1fr_1.4fr]">
          <div>
            <b className="block pb-2">엑셀 입력 판매처</b>
            <table className={LIST_TABLE}>
              <thead>
                <tr>
                  <th>판매처</th>
                  <th className="w-[80px]">상태</th>
                  <th className="w-[90px]">열설정</th>
                </tr>
              </thead>
              <tbody>
                {list.map((vendor) => (
                  <tr
                    key={vendor.id}
                    className={cn(
                      'text-center',
                      vendor.id === current.id && 'bg-[#ecf5ff]'
                    )}
                  >
                    <td className="font-bold">{vendor.name}</td>
                    <td>{vendor.columnMapping ? '설정됨' : '설정 전'}</td>
                    <td>
                      <button
                        type="button"
                        aria-pressed={vendor.id === current.id}
                        aria-label={`${vendor.name} 설정변경`}
                        className={LIST_SMALL}
                        disabled={saving}
                        onClick={() => setVendorId(vendor.id)}
                      >
                        설정변경
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <MappingForm
            key={current.id}
            vendor={current}
            onSaving={setSaving}
            onClose={onClose}
          />
        </div>
      )}
    </ListDialog>
  );
}

function MappingForm({
  vendor,
  onSaving,
  onClose,
}: {
  vendor: ManualOrderVendor;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const save = useSaveOrderColumnMapping();
  const fileInput = useRef<HTMLInputElement>(null);
  const loadId = useRef(0);
  const [headerRow, setHeaderRow] = useState(
    String(vendor.columnMapping?.headerRow ?? 1)
  );
  const [columns, setColumns] = useState<DraftColumns>(
    vendor.columnMapping?.columns ?? {}
  );
  const [sample, setSample] = useState<{
    titles: string[];
    values: string[];
  } | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(
    null
  );
  const row = Number(headerRow);
  const validRow = headerRow !== '' && row <= MAX_HEADER_ROW;

  const load = async (file: File) => {
    loadId.current += 1;

    const id = loadId.current;

    setMessage(null);

    if (!validRow) {
      setMessage({ text: '제목 줄 번호를 확인해 주세요.', bad: true });

      return;
    }

    try {
      const data = await file.arrayBuffer();

      if (id !== loadId.current) {
        return;
      }

      const read = sampleOf(readSheet(data, file.name), row);
      const guessed = guessColumns(read.titles);
      const count = Object.keys(guessed).length;

      setSample(read);

      if (count > 0) {
        setColumns(guessed);
      }

      setMessage({
        text:
          count > 0
            ? `발주서 ${row || 1}번째 줄에서 열 ${count}개를 찾아 채웠습니다.`
            : '아는 제목을 찾지 못했습니다. 열을 직접 골라 주세요.',
        bad: count === 0,
      });
    } catch (error) {
      if (id !== loadId.current) {
        return;
      }

      setMessage({
        text:
          error instanceof SheetReadError
            ? error.message
            : '파일을 읽지 못했습니다. 다시 선택해 주세요.',
        bad: true,
      });
    }
  };

  const submit = async () => {
    const mapping = validRow ? mappingOf(row, columns) : null;

    if (!mapping) {
      setMessage({
        text: validRow
          ? '필수 열을 선택해 주세요.'
          : '제목 줄 번호를 확인해 주세요.',
        bad: true,
      });

      return;
    }

    setMessage(null);
    onSaving(true);

    try {
      await save.mutateAsync({ id: vendor.id, data: mapping });
      setMessage({
        text: `${vendor.name} 열 설정을 저장했습니다.`,
        bad: false,
      });
    } catch (error) {
      setMessage({
        text: getServerDenyMessage(error, '열 설정을 저장하지 못했습니다.'),
        bad: true,
      });
    } finally {
      onSaving(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <b>{vendor.name}</b>
        <label className="ml-auto flex items-center gap-1">
          제목 줄
          <input
            inputMode="numeric"
            className={cn(LIST_INPUT, 'w-[50px] text-right')}
            value={headerRow}
            disabled={save.isPending}
            onChange={(e) => {
              loadId.current += 1;
              setHeaderRow(e.target.value.replace(/\D/g, '').slice(0, 4));
            }}
          />
          번째 줄
        </label>
        <input
          ref={fileInput}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          aria-label="열을 불러올 발주서 파일"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';

            if (file) {
              void load(file);
            }
          }}
        />
        <button
          type="button"
          className={LIST_SMALL}
          disabled={save.isPending}
          onClick={() => fileInput.current?.click()}
        >
          발주서로 열 불러오기
        </button>
      </div>
      <table className={cn(LIST_TABLE, 'table-fixed')}>
        <thead>
          <tr>
            <th className="w-[120px]">주문 정보</th>
            <th className="w-[130px]">엑셀 열</th>
            <th>발주서 값 예시</th>
          </tr>
        </thead>
        <tbody>
          {COLUMN_ORDER.map((column) => {
            const letter = columns[column] ?? '';
            const label = ORDER_COLUMN_LABEL[column];

            return (
              <tr key={column} className="text-center">
                <td className="font-bold">
                  {label}
                  {isRequiredColumn(column) && ' *'}
                </td>
                <td>
                  <select
                    aria-label={`${label} 엑셀 열`}
                    className={cn(LIST_INPUT, 'w-full px-1')}
                    value={letter}
                    disabled={save.isPending}
                    onChange={(e) =>
                      setColumns((prev) => ({
                        ...prev,
                        [column]: e.target.value,
                      }))
                    }
                  >
                    <option value="">없음</option>
                    {letter && !LETTERS.includes(letter) && (
                      <option value={letter}>{letter}</option>
                    )}
                    {LETTERS.map((value, i) => (
                      <option key={value} value={value}>
                        {value}
                        {sample?.titles[i] ? ` ${sample.titles[i]}` : ''}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="truncate">
                  {letter && sample?.values[columnIndex(letter)]}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="my-2">
        * 는 필수입니다. 금액 열이 없으면 0원으로 저장합니다. 제목 줄이 없으면
        0을 적어 주세요.
      </p>
      <div className="flex justify-center gap-1 pt-2">
        <button
          type="button"
          className={LIST_BUTTON_PRIMARY}
          disabled={save.isPending}
          onClick={() => void submit()}
        >
          {save.isPending ? '저장 중' : '저장'}
        </button>
        <button
          type="button"
          className={LIST_BUTTON}
          disabled={save.isPending}
          onClick={onClose}
        >
          닫기
        </button>
      </div>
      <p
        role={message?.bad ? 'alert' : 'status'}
        className={cn(
          'min-h-[28px] pt-2.5 text-center font-bold',
          message?.bad && 'text-[#b3261e]'
        )}
      >
        {message?.text}
      </p>
    </div>
  );
}
