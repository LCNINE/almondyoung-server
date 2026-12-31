'use client';

import type { ReactNode } from 'react';
import type {
  CustomerReturnView,
  CustomerReturnViewItem,
} from '@/lib/types/dto/customer-returns';
import { cn } from '@/lib/utils/ui';
import {
  kindLabel,
  reasonLabel,
  RETURN_FEE_BEARER_LABELS,
  currentStatusLabel,
} from '../../customer-return-labels';
import {
  entryOf,
  isMissingClosed,
  remainingQty,
  returnItems,
  shortQty,
  type ReceiveEntry,
} from '../../receive-form';
import { TABLE, TOOL_BUTTON } from '../screen-styles';
import { resultText } from './receive-copy';
import { isReceivable, type ReadyBox, type ReceiveBox } from './receive-box';
import type { ReceiveTarget } from './use-receive-returns';

type OnEdit = (itemId: string, change: Partial<ReceiveEntry>) => void;

const bearerText = (feeBearer: string) =>
  feeBearer === 'customer' || feeBearer === 'seller'
    ? `${RETURN_FEE_BEARER_LABELS[feeBearer]} 부담`
    : feeBearer;

export function ReturnBox({
  target,
  box,
  sending,
  onEdit,
  onReload,
  children,
}: {
  target: ReceiveTarget;
  box: ReceiveBox;
  sending: boolean;
  onEdit: OnEdit;
  onReload: () => void;
  children?: ReactNode;
}) {
  const { view, phase, error } = box;
  const kind = kindLabel(target.kind);

  return (
    <section aria-label={`${kind} ${target.orderNo}`} className="mt-[18px]">
      <div className="mb-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[14px]">
        <b>
          {kind}
          {target.customerName && ` · ${target.customerName}`}
        </b>
        <span>{target.orderNo}</span>
        {view && (
          <>
            <span>
              {reasonLabel(view.reason)} · {bearerText(view.feeBearer)}
            </span>
            {view.pickup?.waybillNo && (
              <span>회수 송장 {view.pickup.waybillNo}</span>
            )}
          </>
        )}
      </div>
      {view?.note && (
        <p className="mb-1.5 break-words whitespace-pre-wrap">
          고객 메모: {view.note}
        </p>
      )}
      {children}

      {phase === 'loading' && <p>불러오는 중이에요</p>}
      {isReceivable(box) && (
        <Lines
          box={box}
          locked={sending || box.command !== null}
          onEdit={onEdit}
        />
      )}
      {phase === 'ready' && view && !isReceivable(box) && (
        <p>
          지금은 입고처리할 수 없는 {kind}이에요. 상태:{' '}
          {currentStatusLabel(
            view.kind,
            view.status,
            view.settlement?.state === 'in_progress'
          )}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-2 text-[14px] font-semibold text-[#a94442]"
        >
          {error}
        </p>
      )}
      {phase === 'failed' && (
        <p role="alert" className="mt-2 text-[#a94442]">
          {kind} 내용을 불러오지 못했어요{' '}
          <button type="button" className={TOOL_BUTTON} onClick={onReload}>
            다시 불러오기
          </button>
        </p>
      )}
    </section>
  );
}

function Lines({
  box,
  locked,
  onEdit,
}: {
  box: ReadyBox;
  locked: boolean;
  onEdit: OnEdit;
}) {
  const { view, form } = box;
  const short = shortQty(view, form) > 0;

  return (
    <>
      <div className="overflow-x-auto">
        <table className={cn(TABLE, 'min-w-[720px]')}>
          <thead>
            <tr>
              <th scope="col" className="w-[46%]">
                상품명 · 옵션
              </th>
              <th scope="col" className="w-[10%]">
                접수
              </th>
              <th scope="col" className="w-[12%]">
                받은 수량
              </th>
              <th scope="col" className="w-[11%]">
                불량
              </th>
              <th scope="col" className="w-[11%]">
                보류
              </th>
              <th scope="col" className="w-[10%]">
                양품
              </th>
            </tr>
          </thead>
          <tbody>
            {returnItems(view).map((item) => {
              const entry = entryOf(form, item.id);

              return (
                <tr key={item.id}>
                  <td className="!text-left">
                    <div>{item.skuName}</div>
                    <ArrivedNote view={view} item={item} />
                  </td>
                  <td>{item.expectedQty}</td>
                  <td>
                    <QtyInput
                      label={`${item.skuName} 받은 수량`}
                      value={entry.received}
                      disabled={locked || remainingQty(view, item) === 0}
                      onChange={(received) => onEdit(item.id, { received })}
                    />
                  </td>
                  <td>
                    <QtyInput
                      label={`${item.skuName} 불량`}
                      value={entry.rejected}
                      disabled={locked || short}
                      onChange={(rejected) => onEdit(item.id, { rejected })}
                    />
                  </td>
                  <td>
                    <QtyInput
                      label={`${item.skuName} 보류`}
                      value={entry.held}
                      disabled={locked || short}
                      onChange={(held) => onEdit(item.id, { held })}
                    />
                  </td>
                  <td>
                    <b className="text-[15px]">
                      {item.arrivedQty +
                        entry.received -
                        entry.rejected -
                        entry.held}
                    </b>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p role="status" className="mt-2 text-[14px] font-semibold">
        {resultText(view, form)}
      </p>
    </>
  );
}

function ArrivedNote({
  view,
  item,
}: {
  view: CustomerReturnView;
  item: CustomerReturnViewItem;
}) {
  const missing = isMissingClosed(view)
    ? Math.max(0, item.expectedQty - item.arrivedQty)
    : 0;

  return (
    <>
      {item.arrivedQty > 0 && (
        <div className="text-[12px] text-[#6b7280]">
          먼저 {item.arrivedQty}개를 받았어요
        </div>
      )}
      {missing > 0 && (
        <div className="text-[12px] text-[#6b7280]">
          {missing}개는 미도착으로 닫았어요
        </div>
      )}
    </>
  );
}

function QtyInput({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      className="h-[30px] w-[60px] border border-[#bbb] bg-white px-2 text-right disabled:bg-[#f3f3f3] disabled:text-[#767676]"
      value={value}
      disabled={disabled}
      onFocus={({ target }) => target.select()}
      onChange={({ target }) =>
        onChange(Number(target.value.replace(/\D/g, '')))
      }
    />
  );
}
