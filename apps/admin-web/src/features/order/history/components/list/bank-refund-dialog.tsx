'use client';

import { Can } from '@/components/auth/can';
import { canExecuteBankRefund } from '@/features/payments/components/refund-table/bank-refund';
import { RefundConfirmCell } from '@/features/payments/components/refund-table/confirm-cell';
import {
  useBankRefundForm,
  type BankRefundFormProps,
} from '@/features/payments/components/refund-table/use-bank-refund-form';
import { TOSS_BANKS } from '@/lib/constants/toss-banks';
import { useConfirmRefund, useExecuteBankRefund } from '@/lib/services/wallet';
import {
  LIST_ACTION,
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { ListDialog, Notice, NoticeLine } from './list-dialog';

/** 무통장 주문의 환불 계좌 입력 */
export function BankRefundDialog({
  cancelled = false,
  ...props
}: BankRefundFormProps & { cancelled?: boolean }) {
  const { onClose } = props;
  const form = useBankRefundForm(props);
  const { target, busy } = form;

  return (
    <ListDialog
      title={cancelled ? '주문 취소 완료 · 환불 계좌 입력' : '계좌로 환불'}
      className="sm:max-w-[640px]"
      locked={form.sending}
      onClose={onClose}
      footer={
        <>
          <Can run={useExecuteBankRefund}>
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              onClick={() => void form.submit()}
              disabled={
                !form.ready ||
                busy ||
                (!!target && !canExecuteBankRefund(target))
              }
            >
              {busy ? '처리 중...' : '계좌로 환불'}
            </button>
          </Can>
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={onClose}
            disabled={form.sending}
          >
            닫기
          </button>
        </>
      }
    >
      <Notice tone="danger">
        {cancelled && (
          <NoticeLine>
            <b>주문은 취소됐습니다.</b> 닫으면 환불 계좌를 나중에 입력할 수
            있습니다.
          </NoticeLine>
        )}
        <NoticeLine>
          계좌로 환불을 누르면 <b>입력한 계좌로 실제 돈이 나갑니다.</b>
        </NoticeLine>
        {target?.failureCode === 'PROVIDER_EXCEPTION' && (
          <NoticeLine>
            이전과 같은 계좌를 입력해 주세요. 송금 결과가 확인될 때까지 직접
            송금하지 마세요.
          </NoticeLine>
        )}
      </Notice>
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>환불 금액</th>
            <td>
              {target ? (
                <b className="text-[15px]">
                  {target.amount.toLocaleString('ko-KR')}원
                </b>
              ) : form.listFailed ? (
                <span role="alert" className="text-[#c20000]">
                  환불 내역을 불러오지 못했습니다. 다시 시도해 주세요.
                </span>
              ) : (
                '확인하는 중'
              )}
            </td>
          </tr>
          <tr>
            <th>은행</th>
            <td>
              <select
                aria-label="환불 은행"
                className={`${LIST_INPUT} w-[200px]`}
                value={form.bank}
                disabled={busy}
                onChange={(e) => form.setBank(e.target.value)}
              >
                <option value="">은행 선택</option>
                {TOSS_BANKS.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          <tr>
            <th>계좌번호</th>
            <td>
              <input
                aria-label="환불 계좌번호"
                inputMode="numeric"
                maxLength={20}
                className={`${LIST_INPUT} w-[200px]`}
                value={form.accountNumber}
                disabled={busy}
                onChange={(e) => form.setAccountNumber(e.target.value)}
              />
            </td>
          </tr>
          <tr>
            <th>예금주</th>
            <td>
              <input
                aria-label="예금주명"
                maxLength={100}
                className={`${LIST_INPUT} w-[200px]`}
                value={form.holderName}
                disabled={busy}
                onChange={(e) => form.setHolderName(e.target.value)}
              />
              {form.saved && (
                <p className="mt-1 text-[#666]">
                  고객이 남긴 계좌를 미리 채웠습니다. 가려진 정보는 다시 입력해
                  주세요.
                </p>
              )}
            </td>
          </tr>
          {target?.manualConfirmable && !busy && !form.uncertain && (
            <Can run={useConfirmRefund}>
              <tr>
                <th>이미 송금했다면</th>
                <td>
                  <div className="flex items-center gap-2.5 py-1">
                    <RefundConfirmCell
                      refund={target}
                      label="직접 송금했어요"
                      className={`${LIST_ACTION} no-underline`}
                      onConfirmed={onClose}
                    />
                    <span className="text-[#666]">
                      돈은 나가지 않고 환불 완료로 기록합니다.
                    </span>
                  </div>
                </td>
              </tr>
            </Can>
          )}
        </tbody>
      </table>
    </ListDialog>
  );
}
