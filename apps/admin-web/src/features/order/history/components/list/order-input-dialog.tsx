'use client';

import { useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { OperationReasonFields } from '@/features/order/fulfillments/detail/operation-reason-fields';
import {
  canSubmitOperationReason,
  toOperationReasonPayload,
  type OperationReasonValue,
} from '@/features/order/fulfillments/detail/operation-reasons';
import {
  buildRecipientRevisionPayload,
  missingRecipientFields,
  type RecipientForm,
} from '@/features/order/fulfillments/detail/recipient-revision';
import { actionFailureMessage } from '@/features/order/fulfillments/detail/shipment-action-copy';
import { carrierLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { useCan, usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import {
  useReviseShipmentRecipient,
  useShipmentDetail,
} from '@/lib/services/orders';
import type {
  ReviseShipmentRecipientRequest,
  ShipmentAdminDetail,
} from '@/lib/types/dto/fulfillment';
import { cn } from '@/lib/utils/ui';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import { optionTextOf } from '../../utils/option-text';
import { isMaskedRecipient } from '../../utils/masked-recipient';
import { recipientEditBlockOf, type WorkRow } from '../../utils/work-rows';
import { PurchaseSatisfactionSection } from '../purchase-satisfaction-section';
import { LIST_INPUT } from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';
import { shownChannelOrderNo } from '@/lib/utils/order-no';

const BUTTON =
  'inline-flex h-8 items-center rounded-[3px] px-3 text-[13px] text-white disabled:cursor-not-allowed disabled:opacity-50';

type Field = {
  key: Exclude<keyof RecipientForm, 'entrancePassword'>;
  label: string;
  required?: boolean;
};

const RECIPIENT: Field[] = [
  { key: 'recipientName', label: '수령자', required: true },
  { key: 'phone', label: '휴대폰', required: true },
  { key: 'postalCode', label: '우편번호', required: true },
  { key: 'roadAddress', label: '주소', required: true },
  { key: 'detailAddress', label: '주소2', required: true },
  { key: 'deliveryNote', label: '상세요구사항' },
];

function Row({
  label,
  required = false,
  children,
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="mb-1.5 flex min-h-6 items-start">
      <span
        className={cn(
          'w-[96px] shrink-0 pt-1 pr-2 text-right font-bold',
          required && 'text-[#f00]'
        )}
      >
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Box({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-6 rounded-[2px] border border-[#b6bec6] bg-[#f7f7f7] px-2.5 py-0.5 break-words whitespace-pre-wrap">
      {children || ' '}
    </div>
  );
}

function formOf(detail: ShipmentAdminDetail): RecipientForm {
  const stored: Record<string, unknown> = { ...detail.recipientSnapshot };
  const text = (key: string) =>
    typeof stored[key] === 'string' ? (stored[key] as string) : '';

  return {
    recipientName: text('recipientName'),
    phone: text('phone'),
    postalCode: text('postalCode'),
    roadAddress: text('roadAddress'),
    detailAddress: text('detailAddress'),
    deliveryNote: text('deliveryNote'),
    entrancePassword: '',
  };
}

type Request = {
  shipmentId: string;
  data: ReviseShipmentRecipientRequest;
  idempotencyKey: string;
};

/** 입력확인. 받는 분 정보는 아직 발송하지 않은 상자에서 고친다 */
export function OrderInputDialog({
  row,
  rows,
  onClose,
}: {
  row: WorkRow;
  /** 이 주문의 줄 */
  rows: WorkRow[];
  onClose: () => void;
}) {
  const { canRun } = usePermissionCheck();
  // 고치기 시작할 때 본 상자. 그 사이 바뀌었으면 서버가 거절하게 이 버전으로 보낸다
  const [base, setBase] = useState<ShipmentAdminDetail | null>(null);
  const editing = base !== null;
  const [draft, setDraft] = useState<RecipientForm | null>(null);
  const [reason, setReason] = useState<OperationReasonValue>({
    otherText: '',
    note: '',
  });
  const [showErrors, setShowErrors] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // 응답을 못 받은 요청은 같은 키로 다시 보낸다
  const [unanswered, setUnanswered] = useState<Request | null>(null);
  const shipmentId = row.box?.shipmentId ?? '';
  const read = useCan(['fulfillment.shipment.read']);
  const detail = useShipmentDetail(
    read.status === 'ready' && read.allowed ? shipmentId : ''
  );
  const revise = useReviseShipmentRecipient();
  const queryClient = useQueryClient();
  const block = recipientEditBlockOf(row);
  const canEdit = block === null && canRun(useReviseShipmentRecipient);
  const form = draft;
  // 상자에서 고친 받는 분 정보는 주문 원본에 남지 않으므로 상자 것을 먼저 보인다
  const inBox = detail.data?.recipientSnapshot ? formOf(detail.data) : null;
  const locked = revise.isPending || unanswered !== null;

  const shown: Record<Field['key'], string | undefined> = inBox ?? {
    recipientName: row.receiverName,
    phone: row.phone,
    postalCode: row.postalCode,
    roadAddress: row.roadAddress ?? row.address,
    detailAddress: row.detailAddress,
    deliveryNote: row.deliveryNote,
  };

  const send = async (request: Request) => {
    setProblem(null);

    try {
      await revise.mutateAsync(request);
      toast.success('수정했습니다.');
      onClose();
    } catch (error) {
      const { status } = parseServerError(error);
      const noAnswer = status === null || status >= 500;

      setUnanswered(noAnswer ? request : null);
      setProblem(
        noAnswer
          ? '응답을 받지 못했습니다. 같은 요청을 다시 보내면 한 번만 처리됩니다.'
          : actionFailureMessage(error, 'recipient')
      );
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    }
  };

  const startEdit = async () => {
    setProblem(null);

    const { data, isError } = await detail.refetch();

    if (!data || isError) {
      setProblem('받는 분 정보를 불러오지 못했습니다.');

      return;
    }

    const loaded = formOf(data);

    // 가려진 값을 저장하면 실제 주소를 덮어쓴다
    if (isMaskedRecipient(loaded)) {
      setProblem(
        '가려진 정보는 고칠 수 없습니다. 원문을 본 뒤 다시 눌러 주세요.'
      );

      return;
    }

    setDraft(loaded);
    setBase(data);
  };

  const submit = () => {
    if (unanswered) {
      void send(unanswered);

      return;
    }

    if (!form || !base) {
      return;
    }

    if (missingRecipientFields(form).length > 0) {
      setProblem('빨간색 항목을 모두 입력해 주세요.');

      return;
    }

    if (!canSubmitOperationReason('recipient_revision', reason)) {
      setShowErrors(true);
      setProblem('작업 사유를 골라 주세요.');

      return;
    }

    const data = buildRecipientRevisionPayload(form, {
      expectedManifestVersion: base.manifestVersion,
      ...toOperationReasonPayload('recipient_revision', reason),
      currentSnapshot: base.recipientSnapshot,
    });

    if (!data.recipientSnapshot && !data.entrancePassword) {
      setProblem('바뀐 내용이 없습니다.');

      return;
    }

    void send({ shipmentId, data, idempotencyKey: crypto.randomUUID() });
  };

  return (
    <ListDialog
      title="주문정보 입력 (입력확인 페이지)"
      className="sm:max-w-[1330px]"
      locked={revise.isPending}
      onClose={onClose}
    >
      <div className="sticky top-0 z-10 mb-2 bg-white pb-1">
        <div className="flex items-center">
          <b>주문일자 : {dayjs(row.orderDate).format('YYYY-MM-DD HH:mm:ss')}</b>
          <div className="ml-auto flex gap-1">
            <button
              type="button"
              className={cn(BUTTON, 'bg-[#337ab7] hover:bg-[#286090]')}
              disabled={!canEdit || revise.isPending || (editing && !form)}
              title={block ?? (canEdit ? undefined : '권한 없음')}
              onClick={() => (editing ? submit() : void startEdit())}
            >
              {revise.isPending
                ? '처리 중'
                : unanswered
                  ? '같은 요청 다시 보내기'
                  : editing
                    ? '저장'
                    : '수정'}
            </button>
            <button
              type="button"
              className={cn(BUTTON, 'bg-[#d9534f] hover:bg-[#c9302c]')}
              disabled={revise.isPending}
              onClick={onClose}
            >
              닫기
            </button>
          </div>
        </div>
        {problem && (
          <p role="alert" className="text-[#c20000]">
            {problem}
          </p>
        )}
      </div>

      <div className="grid gap-x-12 md:grid-cols-2">
        <div>
          <Row label="주문일자" required>
            <Box>{dayjs(row.orderDate).format('YYYY-MM-DD')}</Box>
          </Row>
          <Row label="판매처" required>
            <Box>
              {row.manualVendorName ?? siteLabel(row.channel)}
            </Box>
          </Row>
          <Row label="판매처주문번호" required>
            <Box>{row.orderNo}</Box>
          </Row>
          {shownChannelOrderNo(row.channelOrderId) !== row.orderNo && (
            <Row label="SEQ 코드">
              <Box>{row.channelOrderId}</Box>
            </Row>
          )}
          <Row label="송장번호">
            <Box>
              {row.box?.waybill?.trackingNo
                ? `${row.box.waybill.trackingNo} (${carrierLabel(row.box.waybill.carrier)})`
                : ''}
            </Box>
          </Row>
          <div className="h-4" />
          <Row label="주문자">
            <Box>{row.customerName}</Box>
          </Row>
          <Row label="회원 아이디">
            <Box>
              {row.memberId ? (
                <a
                  href={`/customer-window/${row.memberId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#1d4f91] hover:underline"
                >
                  {row.memberLoginId ?? row.memberEmail ?? '회원 상세'}
                </a>
              ) : (
                '비회원 주문'
              )}
            </Box>
          </Row>
          <Row label="회원 이메일">
            <Box>{row.memberEmail}</Box>
          </Row>
          <Row label="선후불구분" required>
            <Box>
              {row.shippingFee
                ? `${row.shippingFee.toLocaleString()}원`
                : '선불'}
            </Box>
          </Row>
          {RECIPIENT.map(({ key, label, required }) => (
            <Row key={key} label={label} required={required}>
              {editing && form ? (
                <input
                  aria-label={label}
                  className={cn(LIST_INPUT, 'w-full')}
                  value={form[key]}
                  disabled={locked}
                  onChange={(e) => setDraft({ ...form, [key]: e.target.value })}
                />
              ) : (
                <Box>{shown[key]}</Box>
              )}
            </Row>
          ))}
          {editing && form && (
            <Row label="공동현관 비번">
              <input
                aria-label="공동현관 비밀번호"
                type="password"
                autoComplete="off"
                placeholder="비우면 지금 값 유지"
                className={cn(LIST_INPUT, 'w-full')}
                value={form.entrancePassword}
                disabled={locked}
                onChange={(e) =>
                  setDraft({ ...form, entrancePassword: e.target.value })
                }
              />
            </Row>
          )}
          {row.personalCustomsCode && (
            <Row label="통관부호">
              <Box>{row.personalCustomsCode}</Box>
            </Row>
          )}
          {detail.isError && (
            <p role="alert" className="text-[#c20000]">
              받는 분 정보를 불러오지 못했습니다.{' '}
              <button
                type="button"
                className="underline"
                onClick={() => void detail.refetch()}
              >
                다시 시도
              </button>
            </p>
          )}
          {editing && form && !unanswered && (
            <div className="mt-4 pl-[96px]">
              <OperationReasonFields
                type="recipient_revision"
                value={reason}
                onChange={setReason}
                showErrors={showErrors}
              />
            </div>
          )}
        </div>

        <div>
          {rows.map((r, i) => (
            <div key={r.workKey} className="mb-4">
              <Row label={`${i + 1}. 판매처상품명`} required>
                <Box>{r.productName}</Box>
              </Row>
              <Row label="매칭상품명">
                <Box>
                  <b className="text-[#00f]">
                    {r.workLine?.items
                      .map((item) =>
                        item.qtyPerUnit > 1
                          ? `${item.skuName} x${item.qtyPerUnit}`
                          : item.skuName
                      )
                      .join(', ')}
                  </b>
                </Box>
              </Row>
              <Row label="상품옵션">
                <Box>{optionTextOf(r)}</Box>
              </Row>
              <div className="grid grid-cols-2">
                <Row label="수량" required>
                  <Box>
                    {r.boxQuantity === null ? '일부' : `${r.boxQuantity} 개`}
                  </Box>
                </Row>
                <Row label="금액" required>
                  <Box>
                    {r.boxAmount === null
                      ? '-'
                      : `${r.boxAmount.toLocaleString()} 원`}
                  </Box>
                </Row>
              </div>
            </div>
          ))}
          <Row label="합계">
            <Box>
              {row.totalAmount == null
                ? '-'
                : `${row.totalAmount.toLocaleString()} 원`}
            </Box>
          </Row>
          <Row label="메모">
            <Box>{row.memo}</Box>
          </Row>
          {row.channel === 'medusa' && (
            <PurchaseSatisfactionSection medusaOrderId={row.channelOrderId} />
          )}
        </div>
      </div>
    </ListDialog>
  );
}
