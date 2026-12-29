import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useApiClient } from '../core/data/ApiClientProvider';
import { errorMessage } from '../core/data/errorMessage';
import { useScanner } from '../core/hardware/scan/useScanner';
import {
  receivingReturnsQuery,
  useReceivingReturns,
} from '../domains/customer-returns/api';
import { KIND_LABEL } from '../domains/customer-returns/outcome';
import type { ReceivingItem } from '../domains/customer-returns/types';
import { useReturnGoods } from '../domains/inbound/returnGoods';
import { useFeedback } from '../station/feedback/FeedbackProvider';
import { barPanelOpen } from '../station/useStationKeys';
import { ReturnFrame } from './ReturnFrame';
import { ReturnScanInput } from './ReturnScanInput';

const NO_FILTER = { q: '', barcode: '' };

const STAGE_NOTE: Record<ReceivingItem['stage'], string | null> = {
  awaiting: null,
  partial: '나머지 기다리는 중',
  ready: '검수만 남았어요',
};

const noteOf = ({ customerMasked, kind, stage }: ReceivingItem) =>
  [customerMasked, kind && KIND_LABEL[kind], STAGE_NOTE[stage]]
    .filter(Boolean)
    .join(' · ');

const DAY = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'long',
  day: 'numeric',
});

const looksOf = (item: ReceivingItem) =>
  [
    item.productSummary,
    noteOf(item),
    item.stage !== 'ready' && item.expectedQty - item.arrivedQty,
  ].join('\n');

export function ReturnPick({
  warehouseId,
  notice,
  onOpen,
  onHome,
}: {
  warehouseId: string;
  notice: string;
  onOpen(item: ReceivingItem, code?: string): Promise<string>;
  onHome(): void;
}) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { signal } = useFeedback();
  const [filter, setFilter] = useState(NO_FILTER);
  const [error, setError] = useState(notice);
  const busy = useRef(false);
  const left = useRef(false);
  const list = useReceivingReturns(warehouseId, filter);
  const goods = useReturnGoods(warehouseId).data?.items ?? [];
  const goodsQty = goods.reduce((sum, { quantity }) => sum + quantity, 0);
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const looks = items.map(looksOf);
  const isTwin = (item: ReceivingItem) =>
    looks.filter((look) => look === looksOf(item)).length > 1;
  const filtered = filter.q !== '' || filter.barcode !== '';

  useEffect(() => {
    left.current = false;

    return () => {
      left.current = true;
    };
  }, []);

  const fail = (message: string) => {
    if (left.current) return;

    setError(message);
    signal('error');
  };

  const run = async (work: () => Promise<string>) => {
    if (busy.current) return signal('error');

    busy.current = true;
    setError('');

    try {
      const failed = await work();

      if (failed) fail(failed);
    } catch (caught) {
      fail(errorMessage(caught));
    } finally {
      busy.current = false;
    }
  };

  const find = (next: typeof NO_FILTER) =>
    queryClient.fetchQuery({
      ...receivingReturnsQuery(api, warehouseId, next),
      staleTime: 0,
      retry: false,
    });

  const onCode = (code: string) => {
    if (barPanelOpen()) return signal('error');

    void run(async () => {
      for (const next of [
        { q: '', barcode: code },
        { q: code, barcode: '' },
      ]) {
        const found = await find(next);

        if (left.current) return '';

        if (found.items.length === 1 && found.total === 1)
          return onOpen(found.items[0], code);

        if (found.items.length > 0) {
          setFilter(next);

          return '';
        }
      }

      return '받을 반품에 없는 바코드예요';
    });
  };
  const latest = useRef(onCode);
  latest.current = onCode;
  useScanner(
    useCallback(({ code }: { code: string }) => {
      latest.current(code.trim());
    }, [])
  );

  const title = filtered
    ? '누구의 반품인가요?'
    : list.data
      ? `반품 ${total.toLocaleString('ko-KR')}건`
      : '반품';

  return (
    <ReturnFrame back="메뉴" onBack={onHome}>
      <h1>{title}</h1>
      <div className="flex flex-col gap-2.5">
        <ReturnScanInput placeholder="송장이나 상품을 찍어 주세요" />
        {error && (
          <p role="alert" className="ret-alert">
            {error}
          </p>
        )}
      </div>
      {list.error && !list.data && (
        <div className="ret-stack">
          <p role="alert" className="ret-alert">
            {errorMessage(list.error)}
          </p>
          <button
            type="button"
            className="ret-more"
            onClick={() => void list.refetch()}
          >
            다시 불러오기
          </button>
        </div>
      )}
      {list.data && (
        <section className="ship-card ret-card" aria-label="받을 반품">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ret-row"
              onClick={() =>
                void run(() => onOpen(item, filter.barcode || undefined))
              }
            >
              <span className="min-w-0 flex-1">
                <b className="ret-name">{item.productSummary}</b>
                <span className="ret-sub">{noteOf(item)}</span>
                {(filtered || isTwin(item)) && (
                  <span className="ret-sub block">
                    {`주문 ${item.orderNo} · ${DAY.format(new Date(item.requestedAt))} 신청`}
                  </span>
                )}
              </span>
              {item.stage !== 'ready' && (
                <b className="text-[19px]">
                  {item.expectedQty - item.arrivedQty}개
                </b>
              )}
            </button>
          ))}
          {items.length === 0 && (
            <div className="ret-empty">받을 반품이 없어요</div>
          )}
        </section>
      )}
      {total > items.length && (
        <div className="ret-sub text-center">
          {`나머지 ${(total - items.length).toLocaleString('ko-KR')}건은 찍거나 주문번호로 찾아 주세요`}
        </div>
      )}
      {filtered && (
        <button
          type="button"
          className="ret-more"
          onClick={() => {
            setFilter(NO_FILTER);
            setError('');
          }}
        >
          전체 보기
        </button>
      )}
      {!filtered && goodsQty > 0 && (
        <Link
          to="/putaway"
          search={{ all: 1, from: 'returns' }}
          className="ret-more"
        >
          {`선반에 넣을 반품 양품 ${goodsQty.toLocaleString('ko-KR')}개`}
        </Link>
      )}
    </ReturnFrame>
  );
}
