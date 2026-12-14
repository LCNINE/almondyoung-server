'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

export type OrderActionOutcome = {
  state: 'unknown' | 'pending' | 'applied';
  amendmentId: string | null;
};

type OrderActionPanelProps = {
  kind: string;
  orderId: string;
  actionLabel: string;
  resultNotice: string;
  pending: boolean;
  outcome: OrderActionOutcome | null;
  appliedStatus: string | null;
  working: boolean;
  onCheckOutcome: () => void;
  children: ReactNode;
};

/** Shared order action frame. It does not hold the key, request body, or personal data. */
export function OrderActionPanel({
  kind,
  orderId,
  actionLabel,
  resultNotice,
  pending,
  outcome,
  appliedStatus,
  working,
  onCheckOutcome,
  children,
}: OrderActionPanelProps) {
  const [handoffAt, setHandoffAt] = useState<string | null>(null);

  useEffect(() => {
    if (outcome?.state !== 'unknown') setHandoffAt(null);
  }, [outcome?.state]);

  return (
    <section
      id={`cs-${kind}-line`}
      tabIndex={-1}
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label={`${actionLabel} 작업`}
    >
      <h3 className="text-sm font-semibold text-gray-900">
        {actionLabel} 영향 확인
      </h3>
      <p className="mt-1 text-sm text-gray-600">
        선택한 작업의 가능성과 영향을 확인한 뒤 한 건씩 적용합니다.{' '}
        {resultNotice}
      </p>

      {pending && (
        <div
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
          role="status"
        >
          <p className="font-medium">
            앞선 {actionLabel}의 결과를 확인해야 합니다.
          </p>
          <p className="mt-1">
            결과를 모르는 동안 새 작업을 보내지 않습니다. 이 탭을 새로 고쳐도
            같은 작업 키로 결과를 다시 조회할 수 있습니다.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-2"
            disabled={working}
            onClick={onCheckOutcome}
          >
            {working ? '결과 확인 중…' : '같은 작업 결과 확인'}
          </Button>

          {outcome?.state === 'unknown' && (
            <>
              <p className="mt-2">
                결과 모름: 미실행의 증거가 아닙니다. 새 적용을 하지 말고 같은
                키의 결과만 다시 확인하세요.
              </p>
              <Button
                type="button"
                variant="outline"
                className="mt-2"
                onClick={() => setHandoffAt(new Date().toLocaleString('ko-KR'))}
              >
                담당자에게 넘길 내용 표시
              </Button>
              {handoffAt && (
                <p className="mt-2" role="note">
                  담당자에게 전달: 주문 {orderId} · 작업 {actionLabel}({kind}) ·
                  확인 시각 {handoffAt}. 주문 기록과 작업 결과를 대조해 주세요.
                </p>
              )}
            </>
          )}

          {outcome?.state === 'pending' && (
            <p className="mt-2">
              편집 기록은 확인됐습니다. 정산·후속 처리 중입니다. {resultNotice}
            </p>
          )}
        </div>
      )}

      {appliedStatus && (
        <p
          role="status"
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
        >
          {actionLabel} 편집이 기록됐습니다.{' '}
          {appliedStatus === 'settling' ? '정산·후속 처리 중입니다. ' : ''}
          {resultNotice}
        </p>
      )}

      {outcome?.state === 'applied' && !pending && (
        <p
          role="status"
          className="mt-3 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900"
        >
          같은 작업 키의 {actionLabel} 편집 기록을 확인했습니다. {resultNotice}
        </p>
      )}

      {children}
    </section>
  );
}
