'use client';

// 임시: WMS 출고가 시작되면 지운다(셀메이트 업로드 송장 정정)
import { useId, useRef, useState } from 'react';
import { parseServerError } from '@/lib/api/server-error';
import { Can } from '@/components/auth/can';
import type { SellmateWaybillCorrectionKind } from '@/lib/api/domains/orders/sellmate-waybills.client';
import { useCorrectSellmateWaybill } from '@/lib/services/orders/mutations';
import { useSellmateOrderWaybills } from '@/lib/services/orders/queries';
import { cn } from '@/lib/utils';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_LINK,
} from '@/components/common/list-styles';
import { ListDialog, Notice, NoticeLine } from './list-dialog';

type Target = {
  salesOrderId: string;
  orderNo: string;
  waybillId: string;
  carrier: string;
  trackingNo: string;
};

const KIND_LABEL: Record<SellmateWaybillCorrectionKind, string> = {
  void: '무효',
  restore: '복구',
  replace: '교체',
  reassign: '다른 주문으로 옮기기',
};

const ERROR_TEXT: Record<string, string> = {
  SELLMATE_WAYBILL_ALREADY_VOIDED:
    '이미 무효가 된 송장이에요. 다시 조회해 주세요.',
  SELLMATE_WAYBILL_NOT_VOIDED: '무효가 아닌 송장은 복구할 수 없어요.',
  SELLMATE_WAYBILL_TRACKING_TAKEN: '그 주문에 같은 번호가 이미 붙어 있어요.',
  SELLMATE_WAYBILL_TRACKING_VOIDED:
    '그 주문에서 무효가 된 번호예요. 그 송장을 복구해 주세요.',
  SELLMATE_WAYBILL_TRACKING_IN_WMS: '물류센터가 낸 송장 번호와 같아요.',
  SELLMATE_WAYBILL_TRACKING_UNCHANGED: '번호와 택배사가 지금과 같아요.',
  SELLMATE_WAYBILL_SAME_ORDER: '지금 주문과 같은 주문이에요.',
  SELLMATE_WAYBILL_ORDER_CANCELLED:
    '취소된 주문으로는 옮길 수 없어요. 실물 발송·회수를 확인한 뒤 따로 처리해 주세요.',
  SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL:
    '물류센터 송장이 붙은 주문이에요. 셀메이트 송장을 겹쳐 붙이지 않아요.',
  SELLMATE_WAYBILL_ORDER_NOT_FOUND: '그 주문번호를 찾지 못했어요.',
  SELLMATE_WAYBILL_NOT_FOUND: '송장을 찾지 못했어요. 다시 조회해 주세요.',
  SELLMATE_WAYBILL_IDEMPOTENCY_MISMATCH:
    '바뀐 내용으로 다시 보내려면 창을 닫고 새로 열어 주세요.',
  SELLMATE_WAYBILL_CARRIER_UNKNOWN: '택배사 이름을 알아볼 수 없어요.',
};

// 표의 항목 이름은 프로그램상 라벨이 아니어서 칸마다 aria-label 을 단다
const FIELD = `${LIST_INPUT} focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f6fd6]`;

// 상태 코드가 없으면 서버가 받았는지 모른다(네트워크 끊김·응답 유실). 그때만 «그대로 다시 저장»을 안내한다
const readError = (error: unknown): { text: string; unsure: boolean } => {
  const parsed = parseServerError(error);
  if (parsed.status === null) return { text: '', unsure: true };
  // 서버는 거절 코드를 메시지로 그대로 보낸다
  const message = error instanceof Error ? error.message.trim() : '';
  const known = ERROR_TEXT[parsed.code ?? ''] ?? ERROR_TEXT[message];
  return {
    text: known ?? (parsed.message || '정정하지 못했어요. 다시 조회해 주세요.'),
    unsure: false,
  };
};

/**
 * 업로드 송장 한 줄의 «정정» — 권한이 있으면 창을 열고, 없으면 관리자에게 넘길 내용을 보여 준다.
 * 정정 권한은 업로드와 같은 `order.sellmate_waybill.write` 다.
 */
export function SellmateWaybillCorrection(target: Target) {
  const [open, setOpen] = useState(false);

  return (
    <Can
      run={useCorrectSellmateWaybill}
      fallback={
        <div
          className="text-[11px] text-[#777]"
          title={`정정이 필요하면 관리자에게 주문 ${target.orderNo} · 송장 ${target.trackingNo} 를 알려 주세요. 정정 뒤 이 목록을 다시 조회하면 바뀐 송장이 보여요.`}
        >
          정정은 관리자에게
        </div>
      }
    >
      <button
        type="button"
        className={cn(LIST_LINK, 'text-[11px]')}
        onClick={() => setOpen(true)}
      >
        송장 정정
      </button>
      {open && (
        <CorrectionDialog target={target} onClose={() => setOpen(false)} />
      )}
    </Can>
  );
}

function CorrectionDialog({
  target,
  onClose,
}: {
  target: Target;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<SellmateWaybillCorrectionKind>('void');
  const [trackingNo, setTrackingNo] = useState('');
  const [carrier, setCarrier] = useState('');
  const [orderNo, setOrderNo] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 적용됐는지 모르는 동안은 입력을 잠가 같은 키·같은 본문으로만 다시 보낸다
  const [unsure, setUnsure] = useState(false);
  // 결과를 모르는 채 닫으면 키가 사라진다 — 닫기·Esc·바깥 클릭 모두 이 확인을 거친다(그래도 닫기는 언제나 된다)
  const [confirmClose, setConfirmClose] = useState(false);
  const formId = useId();
  // Enter 연타·버튼 연타가 같은 렌더 안에서 두 번 보내지 않게 한다
  const sending = useRef(false);
  const requestClose = () => (unsure ? setConfirmClose(true) : onClose());
  // 창 하나에 키 하나 — 응답을 못 받고 다시 누르면 같은 키라 한 번만 적용되고 그 결과가 돌아온다
  const idempotencyKey = useRef(crypto.randomUUID());
  const correct = useCorrectSellmateWaybill();
  const history = useSellmateOrderWaybills(target.salesOrderId, true);

  const [restoreId, setRestoreId] = useState('');
  const current = history.data?.waybills.find(
    (waybill) => waybill.id === target.waybillId
  );
  const voided = current ? current.voidedAt !== null : false;
  // 목록은 살아 있는 송장만 보여 준다 — 무효가 된 송장은 이 창에서 골라 복구한다
  const voidedRows = (history.data?.waybills ?? []).filter(
    (waybill) => waybill.voidedAt !== null
  );
  const kinds: SellmateWaybillCorrectionKind[] = voided
    ? ['restore']
    : voidedRows.length > 0
      ? ['void', 'replace', 'reassign', 'restore']
      : ['void', 'replace', 'reassign'];
  const chosen = kinds.includes(kind) ? kind : kinds[0];
  const restoreTarget = voided
    ? target.waybillId
    : restoreId || voidedRows[0]?.id || '';
  const ready =
    reason.trim().length > 0 &&
    (chosen !== 'restore' || restoreTarget.length > 0) &&
    (chosen !== 'replace' || trackingNo.trim().length > 0) &&
    (chosen !== 'reassign' || orderNo.trim().length > 0);

  const submit = () => {
    // 닫기 확인 중에는 저장하지 않는다 — 확인 버튼을 고르는 동안 Enter·저장 버튼이 우발로 보내지 않게
    if (
      !ready ||
      correct.isPending ||
      history.isLoading ||
      sending.current ||
      confirmClose
    )
      return;
    sending.current = true;
    setError(null);
    correct.mutate(
      {
        body: {
          kind: chosen,
          waybillId: chosen === 'restore' ? restoreTarget : target.waybillId,
          trackingNo: chosen === 'replace' ? trackingNo.trim() : undefined,
          carrier:
            chosen === 'replace' && carrier.trim() ? carrier.trim() : undefined,
          orderNo: chosen === 'reassign' ? orderNo.trim() : undefined,
          reason: reason.trim(),
        },
        idempotencyKey: idempotencyKey.current,
      },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: () => onClose(),
        onError: (e) => {
          const read = readError(e);
          setUnsure(read.unsure);
          setError(
            read.unsure
              ? `응답을 받지 못해 적용됐는지 몰라요. 입력은 그대로 잠가 두었어요 — [${KIND_LABEL[chosen]} 저장]을 다시 누르면 이미 적용됐어도 한 번만 반영돼요. 창을 닫았다면 정정 이력에서 먼저 확인해 주세요.`
              : read.text
          );
        },
      }
    );
  };

  return (
    <ListDialog
      title="셀메이트 송장 정정"
      className="sm:max-w-[640px]"
      locked={correct.isPending}
      onClose={requestClose}
      footer={
        <>
          <button
            type="submit"
            form={formId}
            className={LIST_BUTTON_PRIMARY}
            disabled={
              !ready || correct.isPending || history.isLoading || confirmClose
            }
          >
            {correct.isPending ? '정정하는 중' : `${KIND_LABEL[chosen]} 저장`}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={correct.isPending}
            onClick={requestClose}
          >
            닫기
          </button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {confirmClose && (
          <div role="alert">
            <Notice tone="danger" title="닫기 전에 확인해 주세요">
              <NoticeLine>
                정정이 적용됐는지 아직 몰라요. 창을 닫으면 같은 요청으로 다시
                저장할 수 없어서, 다시 열어 정정하기 전에 이 주문의 정정
                이력에서 이 송장이 이미 바뀌었는지 먼저 확인해야 해요.
              </NoticeLine>
              <div className="mt-1.5 flex gap-1">
                <button type="button" className={LIST_BUTTON} onClick={onClose}>
                  그래도 닫기
                </button>
                <button
                  type="button"
                  className={LIST_BUTTON_PRIMARY}
                  autoFocus
                  onClick={() => setConfirmClose(false)}
                >
                  창 유지
                </button>
              </div>
            </Notice>
          </div>
        )}
        <Notice
          tone="info"
          title={`주문 ${target.orderNo} · ${target.trackingNo}${voided ? ' (무효)' : ''}`}
        >
          <NoticeLine>
            셀메이트 발송파일로 붙은 송장이에요. 고객 배송조회는 택배사 사건이
            오기 전까지 «배송 상태 확인 중»으로 보여요.
          </NoticeLine>
          <NoticeLine>
            무효·교체는 원 번호를 무효로 남기고, 옮기기는 원 주문과 받은 주문을
            남겨요. 사유·담당자도 이력에 남아요.
          </NoticeLine>
        </Notice>
        {/* 저장 뒤에 나타나는 결과라 이 자리만 읽어 준다 */}
        <div role="alert" aria-live="assertive">
          {error && (
            <Notice
              tone="danger"
              title={unsure ? '적용됐는지 확인해야 해요' : '정정하지 못했어요'}
            >
              <NoticeLine>{error}</NoticeLine>
            </Notice>
          )}
        </div>
        <table className={LIST_FORM_TABLE}>
          <tbody>
            <tr>
              <th>할 일</th>
              <td>
                {kinds.map((value) => (
                  <label
                    key={value}
                    className="mr-3 inline-flex items-center gap-1"
                  >
                    <input
                      type="radio"
                      name="sellmate-correction-kind"
                      checked={chosen === value}
                      disabled={correct.isPending || unsure}
                      onChange={() => setKind(value)}
                    />
                    {KIND_LABEL[value]}
                  </label>
                ))}
              </td>
            </tr>
            {chosen === 'replace' && (
              <>
                <tr>
                  <th>새 송장번호</th>
                  <td>
                    <input
                      className={FIELD}
                      name="sellmate-correction-tracking-no"
                      disabled={correct.isPending || unsure}
                      aria-label="새 송장번호"
                      autoComplete="off"
                      value={trackingNo}
                      onChange={(e) => setTrackingNo(e.target.value)}
                    />
                  </td>
                </tr>
                <tr>
                  <th>택배사</th>
                  <td>
                    <input
                      className={FIELD}
                      name="sellmate-correction-carrier"
                      disabled={correct.isPending || unsure}
                      aria-label="택배사"
                      autoComplete="off"
                      placeholder="비우면 그대로"
                      value={carrier}
                      onChange={(e) => setCarrier(e.target.value)}
                    />
                  </td>
                </tr>
              </>
            )}
            {chosen === 'restore' && !voided && (
              <tr>
                <th>복구할 송장</th>
                <td>
                  <select
                    className={FIELD}
                    name="sellmate-correction-restore-target"
                    disabled={correct.isPending || unsure}
                    aria-label="복구할 송장"
                    value={restoreTarget}
                    onChange={(e) => setRestoreId(e.target.value)}
                  >
                    {voidedRows.map((waybill) => (
                      <option key={waybill.id} value={waybill.id}>
                        {waybill.trackingNo} (무효)
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            )}
            {chosen === 'reassign' && (
              <tr>
                <th>받을 주문번호</th>
                <td>
                  <input
                    className={FIELD}
                    name="sellmate-correction-order-no"
                    disabled={correct.isPending || unsure}
                    aria-label="받을 주문번호"
                    autoComplete="off"
                    value={orderNo}
                    onChange={(e) => setOrderNo(e.target.value)}
                  />
                </td>
              </tr>
            )}
            <tr>
              <th>사유</th>
              <td>
                <input
                  className={FIELD}
                  name="sellmate-correction-reason"
                  disabled={correct.isPending || unsure}
                  aria-label="사유"
                  autoComplete="off"
                  maxLength={500}
                  placeholder="예: 다른 주문의 번호를 붙였다"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </td>
            </tr>
          </tbody>
        </table>
        <div className="mt-3 font-bold">정정 이력</div>
        {history.isLoading ? (
          <div className="text-[#777]">불러오는 중</div>
        ) : (history.data?.corrections.length ?? 0) === 0 ? (
          <div className="text-[#777]">아직 없어요</div>
        ) : (
          <ul className="mt-1 space-y-1">
            {history.data?.corrections.map((log) => (
              <li key={log.id}>
                {new Date(log.createdAt).toLocaleString('ko-KR')} ·{' '}
                {KIND_LABEL[log.kind]} · {log.fromTrackingNo}
                {log.toTrackingNo ? ` → ${log.toTrackingNo}` : ''}
                {log.kind === 'reassign' && log.fromOrderNo && log.toOrderNo
                  ? ` (주문 #${log.fromOrderNo} → #${log.toOrderNo})`
                  : ''}{' '}
                · {log.reason} · {log.actorName ?? '담당자 미상'}
              </li>
            ))}
          </ul>
        )}
      </form>
    </ListDialog>
  );
}
