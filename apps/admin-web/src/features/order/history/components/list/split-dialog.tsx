'use client';

import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { CircleChevronDown, CircleChevronUp, Divide } from 'lucide-react';
import { OperationReasonFields } from '@/features/order/fulfillments/detail/operation-reason-fields';
import {
  canSubmitOperationReason,
  toOperationReasonPayload,
  type OperationReasonValue,
} from '@/features/order/fulfillments/detail/operation-reasons';
import { actionFailureMessage } from '@/features/order/fulfillments/detail/shipment-action-copy';
import { orders } from '@/lib/api/domains';
import { parseServerError } from '@/lib/api/server-error';
import { useSplitShipment } from '@/lib/services/orders';
import type { SplitShipmentRequest } from '@/lib/types/dto/fulfillment';
import { evenUnits, unitMoves } from '../../utils/even-split';
import { optionTextOf } from '../../utils/option-text';
import { splitMovesOf } from '../../utils/split-moves';
import type { WorkRow } from '../../utils/work-rows';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog, Notice, NoticeLine, SectionTitle } from './list-dialog';

type Request = {
  shipmentId: string;
  data: SplitShipmentRequest;
  idempotencyKey: string;
};

const UNANSWERED =
  '응답을 받지 못했습니다. 같은 요청을 다시 보내면 한 번만 처리됩니다.';

/** 나누기 창들이 같이 쓰는 사유·전송 상태 */
function useSplitForm(onClose: () => void) {
  const [reason, setReason] = useState<OperationReasonValue>({
    otherText: '',
    note: '',
  });
  const [showErrors, setShowErrors] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // 응답을 못 받은 요청은 같은 키로 다시 보내야 두 번 나뉘지 않는다
  const [unanswered, setUnanswered] = useState<Request | null>(null);
  const split = useSplitShipment();
  const queryClient = useQueryClient();

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });

  const reasonReady = () => {
    const ok = canSubmitOperationReason('split', reason);
    setShowErrors(!ok);
    setProblem(ok ? null : '작업 사유를 골라 주세요.');

    return ok;
  };

  /** next 가 null 을 줄 때까지 요청을 이어 보낸다 */
  const run = async (next: () => Promise<Request | null>, retry?: Request) => {
    let request: Request | null = retry ?? null;
    setRunning(true);
    setProblem(null);

    try {
      request ??= await next();

      while (request) {
        await split.mutateAsync(request);
        setUnanswered(null);
        request = null;
        request = await next();
      }

      toast.success('나눴습니다.');
      onClose();
    } catch (error) {
      const { status } = parseServerError(error);
      const noAnswer = request !== null && (status === null || status >= 500);

      setUnanswered(noAnswer ? request : null);
      setProblem(noAnswer ? UNANSWERED : actionFailureMessage(error, 'split'));
    } finally {
      setRunning(false);
      refresh();
    }
  };

  return {
    reason,
    setReason,
    showErrors,
    problem,
    setProblem,
    running,
    unanswered,
    reasonReady,
    run,
    payload: () => toOperationReasonPayload('split', reason),
  };
}

type SplitForm = ReturnType<typeof useSplitForm>;

function SplitShell({
  title,
  className,
  form,
  submitLabel,
  canSubmit = true,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  className?: string;
  form: SplitForm;
  submitLabel: string;
  canSubmit?: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ListDialog
      title={title}
      className={className}
      onClose={onClose}
      locked={form.running}
      footer={
        <>
          {form.problem && (
            <p role="alert" className="w-full text-center text-[#c20000]">
              {form.problem}
            </p>
          )}
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={form.running || !canSubmit}
            onClick={onSubmit}
          >
            {!form.running && submitLabel !== '확인' && (
              <Divide className="mr-1 size-4" />
            )}
            {form.running
              ? '처리 중'
              : form.unanswered
                ? '같은 요청 다시 보내기'
                : submitLabel}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={form.running}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      {children}
      {!form.unanswered && (
        <div className="mt-4">
          <OperationReasonFields
            type="split"
            value={form.reason}
            onChange={form.setReason}
            showErrors={form.showErrors}
          />
        </div>
      )}
    </ListDialog>
  );
}

/** 주문나누기. 상품 하나를 여러 상자로 고르게 나눈다 */
export function EvenSplitDialog({
  row,
  onClose,
}: {
  row: WorkRow;
  onClose: () => void;
}) {
  // 열어 둔 사이 목록이 새로 고쳐져도 열 때 본 상자를 나눈다
  const [box] = useState(row.box);
  const [units] = useState(row.boxQuantity);
  const [parts, setParts] = useState('2');
  const [done, setDone] = useState(0);
  const form = useSplitForm(onClose);

  const submit = () => {
    if (!box || units === null) {
      form.setProblem('이 상자의 판매 수량을 알 수 없어 나눌 수 없습니다.');

      return;
    }

    const count = Number(parts);

    if (!Number.isInteger(count) || count < 2 || count > units) {
      form.setProblem(`2부터 ${units}까지 숫자로 입력해 주세요.`);

      return;
    }

    if (!form.reasonReady()) {
      return;
    }

    const shares = evenUnits(units, count);
    // 응답을 못 받은 요청은 다음 상자 몫이므로 그다음부터 잇는다
    let index = form.unanswered ? done + 1 : done;

    void form.run(async () => {
      setDone(index);
      index += 1;

      if (index >= count) {
        return null;
      }

      // 앞에서 나눈 만큼 원래 상자가 줄고 버전이 오르므로 매번 새로 읽는다
      const current = await orders.fulfillmentOrder.getShipment(box.shipmentId);
      const ids = new Set(
        box.lines
          .filter((l) => l.salesOrderLineId === row.lineId)
          .map((l) => l.shipmentLineId)
      );
      const left = shares[0] + shares.slice(index).reduce((a, b) => a + b, 0);
      const mine = current.lines
        .filter((l) => ids.has(l.id))
        .map((l) => ({
          shipmentLineId: l.id,
          lineVersion: l.lineVersion,
          qty: l.qty,
        }));
      // 다른 사람이 그 사이 나눴으면 남은 수량이 계획과 다르다
      const expected = new Map(
        box.lines.map((l) => [l.shipmentLineId, (l.qty / units) * left])
      );
      const asPlanned =
        mine.length === ids.size &&
        mine.every((l) => expected.get(l.shipmentLineId) === l.qty);
      const moves = asPlanned ? unitMoves(mine, left, shares[index]) : null;

      if (!moves) {
        throw new Error('상자 내용이 바뀌었습니다. 목록에서 다시 열어 주세요.');
      }

      return {
        shipmentId: box.shipmentId,
        data: {
          expectedManifestVersion: current.manifestVersion,
          moves,
          ...form.payload(),
        },
        idempotencyKey: crypto.randomUUID(),
      };
    }, form.unanswered ?? undefined);
  };

  return (
    <SplitShell
      title="주문 나누기"
      className="sm:max-w-[560px]"
      form={form}
      submitLabel="확인"
      onSubmit={submit}
      onClose={onClose}
    >
      <Notice tone="info">
        <NoticeLine>나누고자 하는 개수를 입력해 주세요.</NoticeLine>
        <NoticeLine>나눌 개수는 1보다 큰 값만 유효합니다.</NoticeLine>
        <NoticeLine>
          수량은 입력한 개수로 나누어져 상자마다 담깁니다. 송장은 상자마다 따로
          나옵니다.
        </NoticeLine>
        <NoticeLine>
          <b>
            {row.productName} {units ?? '-'}개를{' '}
            <input
              type="number"
              min={2}
              max={units ?? undefined}
              aria-label="나눌 개수"
              className={`${LIST_INPUT} mx-1 w-14 px-1 text-right`}
              disabled={form.running || done > 0 || form.unanswered !== null}
              value={parts}
              onChange={(e) => setParts(e.target.value)}
            />
            개의 상자로 분리
          </b>
        </NoticeLine>
      </Notice>
      {done > 0 && (
        <p>
          {done}개까지 떼어 냈습니다. 확인을 누르면 나머지를 이어서 나눕니다.
        </p>
      )}
    </SplitShell>
  );
}

/** 수량을 눌러 여는 창. 입력한 수량만 새 상자로 뗀다 */
export function QuantitySplitDialog({
  row,
  onClose,
}: {
  row: WorkRow;
  onClose: () => void;
}) {
  // 열어 둔 사이 목록이 새로 고쳐져도 본 상자 버전 그대로 보낸다. 바뀌었으면 서버가 거절한다
  const [box] = useState(row.box);
  const [skuNames] = useState(
    () => new Map(row.workLine?.items.map((i) => [i.skuId, i.skuName]) ?? [])
  );
  const [qty, setQty] = useState<Record<string, string>>({});
  const form = useSplitForm(onClose);
  const lines = (box?.lines ?? []).filter(
    (l) => l.salesOrderLineId === row.lineId
  );

  const submit = () => {
    if (!box) {
      return;
    }

    if (form.unanswered) {
      void form.run(async () => null, form.unanswered);

      return;
    }

    const result = splitMovesOf(lines, qty, box.totalQty);

    if ('error' in result) {
      form.setProblem(result.error);

      return;
    }

    if (!form.reasonReady()) {
      return;
    }

    void form.run(async () => null, {
      shipmentId: box.shipmentId,
      data: {
        expectedManifestVersion: box.manifestVersion,
        moves: result.moves,
        ...form.payload(),
      },
      idempotencyKey: crypto.randomUUID(),
    });
  };

  return (
    <SplitShell
      title="주문 분리하기"
      className="sm:max-w-[640px]"
      form={form}
      submitLabel="분리하기"
      onSubmit={submit}
      onClose={onClose}
    >
      <Notice tone="info" title="주문 분리하기 사용방법">
        <NoticeLine>
          원래 상자에서 <u>분리하고자 하는 수량</u>을 입력해 주세요.
        </NoticeLine>
        <NoticeLine>분리한 수량은 새 상자에 담깁니다.</NoticeLine>
      </Notice>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>상품명</th>
            <th>옵션명</th>
            <th>수령자</th>
          </tr>
        </thead>
        <tbody>
          <tr className="text-center">
            <td>{row.productName}</td>
            <td>{optionTextOf(row)}</td>
            <td>{row.receiverName || '-'}</td>
          </tr>
        </tbody>
      </table>
      <div className="mt-4 space-y-1.5 text-center">
        {lines.map((line) => {
          const name = skuNames.get(line.skuId) ?? row.productName;

          return (
            <p key={line.shipmentLineId}>
              {lines.length > 1 && `${name} `}
              현재 수량 [ <b>{line.qty}</b> ] 개 중에{' '}
              <input
                type="number"
                min={0}
                max={line.qty}
                aria-label={`${name} 분리할 수량`}
                className={`${LIST_INPUT} w-16 px-1 text-right`}
                disabled={form.running || form.unanswered !== null}
                value={qty[line.shipmentLineId] ?? ''}
                onChange={(e) =>
                  setQty((prev) => ({
                    ...prev,
                    [line.shipmentLineId]: e.target.value,
                  }))
                }
              />{' '}
              <b>개를 주문 분리하기</b>
            </p>
          );
        })}
      </div>
    </SplitShell>
  );
}

function PaneTable({
  title,
  right,
  rows,
  checked,
  onToggle,
  disabled,
}: {
  title: string;
  right?: ReactNode;
  rows: WorkRow[];
  checked: ReadonlySet<string>;
  onToggle: (ids: string[], on: boolean) => void;
  disabled: boolean;
}) {
  const ids = rows.map((r) => r.lineId);
  const all = ids.length > 0 && ids.every((id) => checked.has(id));

  return (
    <div className="min-h-[170px] border border-[#b5b5b5] px-3 pb-3">
      <SectionTitle>
        {title} ({rows.length}) {right}
      </SectionTitle>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th className="w-[50px]">
              <input
                type="checkbox"
                aria-label={`${title} 전체 선택`}
                checked={all}
                disabled={disabled || ids.length === 0}
                onChange={(e) => onToggle(ids, e.target.checked)}
              />
            </th>
            <th className="w-[150px]">주문번호</th>
            <th>상품명/옵션</th>
            <th className="w-[70px]">수량</th>
            <th className="w-[90px]">수령자</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.lineId} className="text-center">
              <td>
                <input
                  type="checkbox"
                  aria-label={`${r.productName} 선택`}
                  checked={checked.has(r.lineId)}
                  disabled={disabled}
                  onChange={(e) => onToggle([r.lineId], e.target.checked)}
                />
              </td>
              <td className="text-[#1d4f91]">{r.orderNo}</td>
              <td className="text-left">
                {r.productName}
                <span className="block text-[#6a58b5]">{optionTextOf(r)}</span>
              </td>
              <td>{r.boxQuantity ?? '일부'}</td>
              <td>{r.receiverName || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 합포나누기. 같은 상자의 상품을 골라 새 상자로 내린다 */
export function BoxSplitDialog({
  row,
  rows,
  onClose,
}: {
  row: WorkRow;
  /** 같은 상자에 든 이 주문의 줄 */
  rows: WorkRow[];
  onClose: () => void;
}) {
  const [box] = useState(row.box);
  const [items] = useState(rows);
  const [down, setDown] = useState<ReadonlySet<string>>(new Set());
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const form = useSplitForm(onClose);
  const busy = form.running || form.unanswered !== null;
  const origin = items.filter((r) => !down.has(r.lineId));
  const separated = items.filter((r) => down.has(r.lineId));

  const toggle = (ids: string[], on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));

      return next;
    });

  const move = (ids: string[], toDown: boolean) => {
    setDown((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (toDown ? next.add(id) : next.delete(id)));

      return next;
    });
    setChecked(new Set());
  };

  const short = origin.filter((r) =>
    box?.lines.some(
      (l) => l.salesOrderLineId === r.lineId && l.reservedQty < l.qty
    )
  );
  const picked = (list: WorkRow[]) =>
    list.filter((r) => checked.has(r.lineId)).map((r) => r.lineId);

  const submit = () => {
    if (!box) {
      return;
    }

    if (form.unanswered) {
      void form.run(async () => null, form.unanswered);

      return;
    }

    const lines = box.lines.filter(
      (l) => l.salesOrderLineId !== null && down.has(l.salesOrderLineId)
    );
    const result = splitMovesOf(
      lines,
      Object.fromEntries(lines.map((l) => [l.shipmentLineId, String(l.qty)])),
      box.totalQty
    );

    if ('error' in result) {
      form.setProblem(
        lines.length === 0 ? '분리할 주문을 먼저 내려 주세요.' : result.error
      );

      return;
    }

    if (!form.reasonReady()) {
      return;
    }

    void form.run(async () => null, {
      shipmentId: box.shipmentId,
      data: {
        expectedManifestVersion: box.manifestVersion,
        moves: result.moves,
        ...form.payload(),
      },
      idempotencyKey: crypto.randomUUID(),
    });
  };

  return (
    <SplitShell
      title="합포나누기"
      className="sm:max-w-[800px]"
      form={form}
      submitLabel="송장 분리하기"
      onSubmit={submit}
      onClose={onClose}
    >
      <Notice tone="danger" title="주의사항 (필독)">
        <NoticeLine>
          <b>원본주문</b>에서 분리할 주문을 선택한 뒤 <u>주문내리기</u>를 누르면{' '}
          <b>분리된 주문</b>으로 내려갑니다.
        </NoticeLine>
        <NoticeLine>
          <b>분리된 주문</b>에서 선택한 뒤 <u>주문올리기</u>를 누르면{' '}
          <b>원본주문</b>으로 되돌아갑니다.
        </NoticeLine>
        <NoticeLine>
          송장이 나온 상자는 송장을 먼저 삭제해야 나눌 수 있습니다.
          {box?.otherOrders &&
            ' 함께 담긴 다른 주문은 원래 상자에 그대로 남습니다.'}
        </NoticeLine>
      </Notice>
      <PaneTable
        title="원본주문"
        rows={origin}
        checked={checked}
        disabled={busy}
        onToggle={toggle}
        right={
          <button
            type="button"
            className={LIST_SMALL}
            disabled={busy || short.length === 0}
            onClick={() =>
              move(
                short.map((r) => r.lineId),
                true
              )
            }
          >
            <CircleChevronDown className="size-3" />
            출고불가능내리기
          </button>
        }
      />
      <div className="my-2 flex justify-center gap-1">
        <button
          type="button"
          className={LIST_SMALL}
          disabled={busy || picked(origin).length === 0}
          onClick={() => move(picked(origin), true)}
        >
          <CircleChevronDown className="size-3" />
          주문내리기
        </button>
        <button
          type="button"
          className={LIST_SMALL}
          disabled={busy || picked(separated).length === 0}
          onClick={() => move(picked(separated), false)}
        >
          <CircleChevronUp className="size-3" />
          주문올리기
        </button>
      </div>
      <PaneTable
        title="분리된 주문"
        rows={separated}
        checked={checked}
        disabled={busy}
        onToggle={toggle}
      />
    </SplitShell>
  );
}
