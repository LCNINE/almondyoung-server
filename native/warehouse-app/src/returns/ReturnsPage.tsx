import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { fetchReturn } from '../domains/customer-returns/api';
import { KIND_LABEL } from '../domains/customer-returns/outcome';
import {
  isSameReceipt,
  keepTally,
  openReturn,
  sentReturns,
} from '../domains/customer-returns/sentReturns';
import { receivingStageOf } from '../domains/customer-returns/stage';
import {
  isComplete,
  putMarksBack,
  scanTally,
  type Tally,
} from '../domains/customer-returns/tally';
import type { ReturnView } from '../domains/customer-returns/types';
import type { SubmitResult } from '../domains/customer-returns/useReturnSubmit';
import { RETURN_GOODS_KEY } from '../domains/inbound/returnGoods';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import { WarehousePicker } from '../domains/warehouse/WarehousePicker';
import { useFeedback } from '../station/feedback/FeedbackProvider';
import { refusalText } from '../stock/api';
import { ReturnPick } from './ReturnPick';
import { ReturnReceive } from './ReturnReceive';

const CLOSED = {
  cancelled: '취소된 반품이에요',
  inspected: '끝난 반품이에요',
} as const;

const OTHER_WAREHOUSE =
  '다른 창고에서 보낸 반품이에요. 그 창고로 바꿔 결과를 확인해 주세요';

const RECEIVED_ELSEWHERE = '다른 창고에서 받은 반품이에요';

type Current =
  | { kind: 'list'; notice: string }
  | {
      kind: 'work';
      view: ReturnView;
      tally: Tally;
      customer: string;
      notice: string;
    };

function scanFirst(view: ReturnView, tally: Tally, code: string): Tally {
  const result = scanTally(view, tally, code);

  return result.kind === 'counted' ? putMarksBack(view, result.tally) : tally;
}

function doneText(view: ReturnView, held: boolean) {
  const isExchange = view.kind === 'exchange';

  if (held) return `. ${isExchange ? '교환은' : '환불은'} CS가 정해요`;
  if (!isExchange) return '. 환불을 요청했어요';

  return view.exchangeReleasedAt ? '' : '. 교환품 출고를 지시했어요';
}

export function ReturnsPage() {
  const { warehouseId } = useWarehouse();

  if (!warehouseId) return <WarehousePicker />;

  return <Returns key={warehouseId} warehouseId={warehouseId} />;
}

function Returns({ warehouseId }: { warehouseId: string }) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { signal } = useFeedback();
  const { toast, show, hide } = useSaveToast();
  const [current, setCurrent] = useState<Current>({ kind: 'list', notice: '' });
  const [turn, setTurn] = useState(0);
  const left = useRef(false);

  useEffect(() => {
    left.current = false;

    return () => {
      left.current = true;
    };
  }, []);

  const goPutAway = () =>
    void navigate({ to: '/putaway', search: { all: 1, from: 'returns' } });

  const rereadList = () =>
    void queryClient.invalidateQueries({
      queryKey: ['customer-return-receiving'],
    });

  const toList = (notice = '') => {
    setTurn((n) => n + 1);
    setCurrent({ kind: 'list', notice });
    rereadList();
    void queryClient.invalidateQueries({ queryKey: [RETURN_GOODS_KEY] });

    if (notice) {
      signal('error');
    }
  };

  const enter = (
    view: ReturnView,
    customer: string,
    { code, refusal }: { code?: string; refusal?: string } = {}
  ): string => {
    if (left.current) return '';

    const stage = receivingStageOf(view);

    if (stage.kind === 'closed') {
      sentReturns.delete(view.id);

      return CLOSED[stage.reason];
    }

    if (view.warehouseId && view.warehouseId !== warehouseId)
      return RECEIVED_ELSEWHERE;

    const before = sentReturns.get(view.id);
    if (
      before?.command &&
      before.warehouseId !== warehouseId &&
      isSameReceipt(before.view, view)
    )
      return OTHER_WAREHOUSE;

    const { sent, changed: isChanged } = openReturn(view, warehouseId, {
      keepCounts: refusal !== undefined,
    });
    const canCount = code !== undefined && !sent.command && !isChanged;
    const tally = canCount ? scanFirst(view, sent.tally, code) : sent.tally;
    keepTally(view.id, tally);

    const notice = isChanged
      ? `그사이 도착 수량이 바뀌었어요. ${isComplete(view, tally) ? '확인해 주세요' : '다시 찍어 주세요'}`
      : (refusal ?? '');

    hide();
    setTurn((n) => n + 1);
    setCurrent({ kind: 'work', view, tally, customer, notice });

    if (notice || sent.command) signal('error');
    else if (code !== undefined) signal('success');

    return '';
  };

  const reopenRefused = (
    latest: ReturnView | null,
    customer: string,
    refusal: string
  ): string => {
    const unread = `${refusal} 반품을 다시 열어 확인해 주세요`;
    if (!latest) return unread;

    try {
      return enter(latest, customer, { refusal });
    } catch {
      return unread;
    }
  };

  const settled = (
    { customer, view }: { customer: string; view: ReturnView },
    result: SubmitResult
  ) => {
    if (result.kind === 'rejected') {
      const failed = reopenRefused(
        result.latest,
        customer,
        refusalText(result.error)
      );

      if (failed) {
        toList(failed);
      }

      return;
    }

    if (result.kind !== 'done' && result.kind !== 'short') return;

    toList();
    signal('complete');
    const who = customer && `${customer} 님 `;

    if (result.kind === 'short')
      return show({
        kind: 'ok',
        detail: `${who}${KIND_LABEL[view.kind]}은 받은 것만 기록했어요. 나머지를 기다려요`,
      });

    const held = result.items.some((item) => item.held > 0);
    const good = result.items.reduce((sum, item) => sum + item.accepted, 0);
    show({
      kind: 'ok',
      detail: `${who}${KIND_LABEL[result.view.kind]}을 입고처리했어요${doneText(result.view, held)}`,
      ...(good > 0 && {
        lines: [`양품 ${good}개를 선반에 넣어 주세요`],
        action: { label: '넣으러 가기', quiet: true, run: goPutAway },
      }),
    });
  };

  return (
    <>
      <SaveToast toast={toast} />
      {current.kind === 'list' ? (
        <ReturnPick
          key={turn}
          warehouseId={warehouseId}
          notice={current.notice}
          onOpen={async (item, code) => {
            const view = await fetchReturn(api, item.id);
            const failed = enter(view, item.customerMasked, { code });

            if (failed) {
              rereadList();
            }

            return failed;
          }}
          onHome={() => void navigate({ to: '/' })}
        />
      ) : (
        <ReturnReceive
          key={turn}
          view={current.view}
          tally={current.tally}
          customer={current.customer}
          warehouseId={warehouseId}
          notice={current.notice}
          onList={() => toList()}
          onSettled={(result) => settled(current, result)}
        />
      )}
    </>
  );
}
