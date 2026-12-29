'use client';

import { useRef, useState, type RefObject } from 'react';
import { toast } from 'sonner';
import { LIST_SMALL } from '@/components/common/list-styles';
import { DialogTitle } from '@/components/ui/dialog';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { useDebounced } from '@/hooks/use-debounced';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCancelInbound,
  useCancelPurchaseOrderReceiptLine,
  useCancelStockEvent,
  useReturnInbound,
  useSuppliers,
  useWarehouses,
} from '@/lib/services/inventory';
import type { StockEventDetailDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { ReturnDialog } from '../../../inbound/components/line-action-menu/return-dialog';
import { useLineLimit } from '../../../inbound/hooks/use-line-limit';
import {
  receiptLineName,
  UNSURE_CLOSED,
} from '../../../inbound/lib/receipt-line-cancel';
import { SOURCE_LABELS } from '../../../inbound/lib/receipt-text';
import { useEventEdit, type EventEdit } from '../../hooks/use-event-edit';
import {
  costFromAmount,
  costProblem,
  deletableQuantity,
  editErrorText,
  editValues,
  eventReason,
  minusOf,
  noteProblem,
  parseNumber,
  quantityEffect,
  quantityProblem,
  receivedOnShelf,
} from '../../utils/event-edit';
import { isUnknown } from '../../utils/delete-reason';
import { cancelReason, occurredText, workLabel } from '../../utils/event-row';
import { numberText } from '../../utils/stock-row';
import { RESULT_UNKNOWN } from '../../utils/stock-write';
import { Select } from '../filter-box';
import { SIGN_COLORS } from './event-columns';
import {
  ACTION,
  ACTION_PRIMARY,
  EventWindow,
  FIELD,
  FORM_TABLE,
  Hint,
  NoteRows,
  RED_NOTE,
  Row,
  SaveMessage,
} from './event-window';

export function EditDialog({
  eventId,
  onClose,
  onOnly,
}: {
  eventId: string;
  onClose: () => void;
  /** 목록에서 이 기록만 보기 */
  onOnly: (eventId: string) => void;
}) {
  const unsure = useRef(false);
  const leave = (go: () => void) => {
    if (unsure.current) toast.error(UNSURE_CLOSED);

    go();
  };
  const edit = useEventEdit(eventId, '입출고 기록 수정', () => leave(onClose));
  const { event } = edit;
  const { blockedReason } = usePermissionCheck();
  // 회송 창을 연 때의 창고. 그 사이 옮겨졌으면 회송 창을 닫고 새 창고를 보여 준다
  const [returningFrom, setReturningFrom] = useState<string | null>(null);
  const returning = !!event && event.warehouseId === returningFrom;
  const { returnLimit, reading } = useLineLimit(
    returning && event ? event.lineId : null,
    event?.warehouseId ?? '',
    !!event && receivedOnShelf(event)
  );
  const isAdjust = !!event && !event.lineId;

  return (
    <>
      <EventWindow
        edit={edit}
        onClose={() => leave(onClose)}
        title={
          <DialogTitle className="mb-1.5 flex h-8 items-center gap-1.5 text-[14px] font-bold">
            <span className="size-[9px] rounded-full bg-[#1f6a9c]" />
            {isAdjust ? '재고조정내역수정' : '입고내역수정'}
          </DialogTitle>
        }
      >
        {event && (
          <EditForm
            event={event}
            edit={edit}
            unsure={unsure}
            onOnly={() => leave(() => onOnly(eventId))}
            onReturn={() => setReturningFrom(event.warehouseId)}
          />
        )}
      </EventWindow>
      {event?.lineId && (
        <ReturnDialog
          line={{ id: event.lineId, name: receiptLineName(event) }}
          warehouseId={event.warehouseId}
          limit={returnLimit}
          {...reading}
          denied={blockedReason(useReturnInbound)}
          open={returning}
          onOpenChange={() => setReturningFrom(null)}
          onReturned={() => void edit.reload()}
          onConflict={() => void edit.reload()}
        />
      )}
    </>
  );
}

function EditForm({
  event,
  edit,
  unsure,
  onOnly,
  onReturn,
}: {
  event: StockEventDetailDto;
  edit: EventEdit;
  /** 삭제를 보냈는데 됐는지 모른다 */
  unsure: RefObject<boolean>;
  onOnly: () => void;
  onReturn: () => void;
}) {
  const { can, canRun, blockedReason } = usePermissionCheck();
  const { draft, editable, change, storedHint } = edit;
  const [typedAmount, setTypedAmount] = useState<{
    event: StockEventDetailDto;
    text: string;
  } | null>(null);
  const operatorName = useOperatorNames([event.actorId]);
  const warehouses = useWarehouses();
  const cancelInbound = useCancelInbound();
  const cancelPurchase = useCancelPurchaseOrderReceiptLine();
  const cancelEvent = useCancelStockEvent();

  const operate = can(['inventory.stock.operate']);
  const adjust = can(['inventory.stock.adjust']);
  const { lineId, source } = event;
  const kind = lineId ? '입고' : '조정';
  const showCost = can(['inventory.cost.read']) && event.unitCost !== undefined;

  // 새로 불러오면 적던 금액은 버리고 수량과 원가로 다시 센다
  const amountDraft =
    editable?.cost && typedAmount?.event === event ? typedAmount.text : null;
  const minus = minusOf(event) && (
    <span className={SIGN_COLORS['-']}>{minusOf(event)}</span>
  );
  const values = editValues(event, draft);
  const quantity = parseNumber(values.quantity);
  const cost = parseNumber(values.cost);
  const amount =
    amountDraft ??
    (quantity !== null && cost !== null ? numberText(quantity * cost) : '');
  const quantityError = event.quantityLock
    ? null
    : quantityProblem(event, values.quantity, { operate, adjust });
  const costError = showCost
    ? costProblem(event, amountDraft?.trim() ? values.cost || '-' : values.cost)
    : null;
  const blocked = !!quantityError || !!costError || !!noteProblem(event, draft);

  const cancelAction = !lineId
    ? useCancelStockEvent
    : source === 'purchase_order'
      ? useCancelPurchaseOrderReceiptLine
      : useCancelInbound;
  const removable = deletableQuantity(event);

  const remove = () => {
    if (removable === null || !canRun(cancelAction)) return;

    const done = `${kind === '입고' ? '입고' : '재고 조정'} 기록을 삭제했어요`;

    const { lastEditId, warehouseId: expectedWarehouseId } = event;

    const send = (
      work: () => Promise<unknown>,
      errorText: (err: unknown) => string
    ) =>
      edit.send(
        async () => {
          unsure.current = false;

          try {
            await work();
          } catch (err) {
            unsure.current = isUnknown(err);

            throw err;
          }
        },
        done,
        errorText
      );

    // 멱등 키를 지키므로 408 도 그대로 다시 보내면 된다
    const receiptErrorText = (err: unknown) =>
      isUnknown(err) ? RESULT_UNKNOWN : editErrorText(err);

    if (!lineId) {
      send(
        () => cancelEvent.mutateAsync({ eventId: event.id, lastEditId }),
        cancelReason
      );
    } else if (source === 'purchase_order') {
      send(
        () =>
          cancelPurchase.mutateAsync({
            receiptLineId: lineId,
            quantity: removable,
            lastEditId,
            expectedWarehouseId,
          }),
        receiptErrorText
      );
    } else {
      send(
        () =>
          cancelInbound.mutateAsync({
            lineId,
            quantity: removable,
            lastEditId,
            expectedWarehouseId,
          }),
        receiptErrorText
      );
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();

        if (!blocked) edit.save(`${kind}내역을 수정했어요`);
      }}
    >
      <fieldset disabled={edit.busy} className="min-w-0">
        <table className={FORM_TABLE}>
          <tbody>
            <ReadOnly
              wide
              label="일자"
              value={occurredText(event.occurredAt).slice(0, 10)}
            />
            <ReadOnly
              wide
              label="최종수정일자"
              value={occurredText(event.lastEditedAt ?? event.recordedAt)}
            />
            <ReadOnly
              wide
              label="상품명"
              value={event.groupName ?? event.skuName}
            />
            <ReadOnly wide label="옵션내용" value={event.skuName} />
            <Row label="창고">
              <Select
                label="창고"
                className={FIELD}
                value={values.warehouseId}
                disabled={!editable?.warehouseId || !warehouses.data}
                options={optionsOf(warehouses.data, {
                  id: event.warehouseId,
                  name: event.warehouseName,
                })}
                onChange={(warehouseId) => change({ warehouseId })}
              />
              {lineId && <Hint>{event.warehouseLock}</Hint>}
              <Hint>{storedHint('warehouseId')}</Hint>
            </Row>
            <ReadOnly
              label="재고작업구분"
              value={source ? SOURCE_LABELS[source] : workLabel(event)}
              hint={eventReason(event)}
            />
            <Row label="공급처">
              <SupplierSelect
                value={values.supplierId}
                current={{
                  id: event.supplierId ?? '',
                  name: event.supplierName ?? '-',
                }}
                editable={!!editable?.supplierId}
                onChange={(supplierId) => change({ supplierId })}
              />
              <Hint>{storedHint('supplierId')}</Hint>
            </Row>
            <Row label={`${kind}수량`}>
              {minus}
              <input
                className={FIELD}
                inputMode="numeric"
                aria-label={`${kind}수량`}
                aria-invalid={!!quantityError || undefined}
                value={values.quantity}
                disabled={!editable?.quantity}
                onChange={(e) => {
                  setTypedAmount(null);
                  change({ quantity: e.target.value });
                }}
              />{' '}
              개{' '}
              <button
                type="button"
                className={cn(LIST_SMALL, 'text-[12px]')}
                onClick={onOnly}
              >
                내역
              </button>
              <Hint error={quantityError}>
                {event.quantityLock ??
                  (quantity !== null &&
                    quantityEffect(event, quantity, values.warehouseId))}
              </Hint>
              <Hint>{storedHint('quantity')}</Hint>
            </Row>
            {showCost && (
              <>
                <Row label="원가">
                  <input
                    className={FIELD}
                    inputMode="numeric"
                    aria-label="원가"
                    aria-invalid={!!costError || undefined}
                    value={values.cost}
                    disabled={!editable?.cost}
                    onChange={(e) => {
                      setTypedAmount(null);
                      change({ cost: e.target.value });
                    }}
                  />{' '}
                  원
                  <Hint error={costError} />
                  <Hint>{storedHint('cost')}</Hint>
                </Row>
                <Row label={`${kind}금액`}>
                  {minus}
                  <input
                    className={FIELD}
                    inputMode="numeric"
                    aria-label={`${kind}금액`}
                    value={amount}
                    disabled={!editable?.cost}
                    onChange={(e) => {
                      setTypedAmount({ event, text: e.target.value });
                      change({
                        cost: costFromAmount(e.target.value, values.quantity),
                      });
                    }}
                    onBlur={() => setTypedAmount(null)}
                  />{' '}
                  원
                </Row>
              </>
            )}
            <ReadOnly
              label="작업자"
              value={operatorName(event.actorId) || '-'}
            />
            <NoteRows edit={edit} />
          </tbody>
        </table>
        <p className={RED_NOTE}>
          {event.deleteLock ??
            blockedReason(cancelAction) ??
            '삭제한 기록은 되살릴 수 없어요.'}
        </p>
        <SaveMessage edit={edit} />
        <div className="mt-4 flex justify-center gap-2.5">
          <button
            type="button"
            className={cn(ACTION, 'border-[#c22] text-[#c22]')}
            disabled={removable === null || !canRun(cancelAction)}
            onClick={remove}
          >
            삭제
          </button>
          {lineId && (
            <button
              type="button"
              className={ACTION}
              disabled={!event.returnableQty || !canRun(useReturnInbound)}
              onClick={onReturn}
            >
              회송
            </button>
          )}
          <button
            type="submit"
            className={ACTION_PRIMARY}
            disabled={blocked || !(operate || adjust)}
          >
            수정완료
          </button>
        </div>
      </fieldset>
    </form>
  );
}

const SUPPLIER_LIMIT = 100;

/** 공급처 목록은 한 번에 100곳까지만 온다. 더 있으면 이름으로 찾게 한다 */
function SupplierSelect({
  value,
  current,
  editable,
  onChange,
}: {
  value: string;
  current: Choice;
  editable: boolean;
  onChange: (id: string) => void;
}) {
  const [word, setWord] = useState('');
  const [searchable, setSearchable] = useState(false);
  const [picked, setPicked] = useState<Choice | null>(null);
  const search = useDebounced(word.trim());
  const { data } = useSuppliers(
    { ...(search && { search }), limit: SUPPLIER_LIMIT },
    { enabled: editable }
  );
  const partial = !!data && data.total > data.data.length;
  const found = optionsOf(data?.data, current);
  const options =
    picked && !found.some((item) => item.value === picked.id)
      ? [{ value: picked.id, label: picked.name }, ...found]
      : found;

  if (partial && !searchable) setSearchable(true);

  return (
    <>
      <Select
        label="공급처"
        className={FIELD}
        value={value}
        disabled={!editable || !data}
        options={options}
        onChange={(id) => {
          const name = options.find((item) => item.value === id)?.label ?? '';

          setPicked({ id, name });
          onChange(id);
        }}
      />
      {editable && searchable && (
        <input
          className={cn(FIELD, 'ml-1')}
          aria-label="공급처 찾기"
          placeholder="공급처 이름"
          value={word}
          onChange={(e) => setWord(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
      )}
      <Hint>
        {editable &&
          partial &&
          '공급처가 많아 일부만 보여요. 이름으로 찾아 주세요'}
      </Hint>
    </>
  );
}

type Choice = { id: string; name: string };

/** 목록에 없는 지금 값도 고른 값으로 보인다 */
function optionsOf(list: Choice[] | undefined, current: Choice) {
  const items = list ?? [];
  const known = items.some((item) => item.id === current.id);

  return (known ? items : [current, ...items]).map(({ id, name }) => ({
    value: id,
    label: name,
  }));
}

function ReadOnly({
  label,
  value,
  wide,
  hint,
}: {
  label: string;
  value: string;
  wide?: boolean;
  hint?: string | null;
}) {
  return (
    <Row label={label}>
      <input
        className={cn(FIELD, wide && 'w-full')}
        aria-label={label}
        value={value}
        disabled
      />
      <Hint>{hint}</Hint>
    </Row>
  );
}
