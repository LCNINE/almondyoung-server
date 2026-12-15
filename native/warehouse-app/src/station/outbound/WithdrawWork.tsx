import { useEffect, useRef, useState, type RefObject } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { errorMessage } from '../../core/data/errorMessage';
import { ApiError } from '../../core/data/httpClient';
import { cn } from '../../core/design/cn';
import { BarcodeInput } from '../../core/hardware/scan/BarcodeInput';
import { useWorkScanQueue } from '../../core/hardware/scan/useWorkScanQueue';
import { lineOfBarcode } from '../../domains/outbound/inspection';
import type {
  ShipmentByWaybill,
  WithdrawalRemoval,
} from '../../domains/outbound/types';
import {
  explainRemovalConflict,
  removeToReturnBin,
  withdrawalRows,
} from '../../domains/outbound/withdraw';
import { useWarehouse } from '../../app/warehouse-context';
import { isReturnBinCode } from '../../domains/returns/returnBin';
import type { Alert, BoxWorkHandle, WithdrawCause } from './model';
import { ScreenActions } from '../ScreenActions';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import { INSPECTION_ACTIONS } from './inspectionActions';
import { AlertLine, QueueTrouble, RecentList, ShipmentMeta } from './panels';
import type { RecentEntry } from './recent';
import { INTAKE_BLOCKED_MESSAGE } from './useInspectionBox';

const ALREADY_EXITED_MESSAGE =
  '이미 다 뺀 상자예요 — 이 상품은 바구니에 넣지 마세요.';

export function WithdrawWork({
  box,
  seq,
  handleRef,
  cause,
  alert,
  recent,
  onAlert,
  onRemoved,
  onDone,
}: {
  box: ShipmentByWaybill;
  /** 부모가 이 화면에 붙인 번호 — 손잡이에 싣는다 */
  seq: number;
  handleRef: RefObject<BoxWorkHandle | null>;
  cause?: WithdrawCause;
  alert: Alert | null;
  recent: readonly RecentEntry[];
  onAlert(message: string, detail?: string): void;
  /** 최근 목록에 적을 것 — 서버가 알려 준 상품 이름, 옛 core 면 찍은 바코드 */
  onRemoved(label: string): void;
  onDone(box: ShipmentByWaybill, exitTo: ShipmentByWaybill['exitTo']): void;
}) {
  const api = useApiClient();
  const [removals, setRemovals] = useState<WithdrawalRemoval[]>(box.removals);
  const removalsRef = useRef(removals);
  removalsRef.current = removals;
  const { warehouseId } = useWarehouse();
  const done = useRef(false);
  // 꺼낸 뒤 기기 저장이 실패하면 같은 스캔이 같은 키로 다시 온다 — 최근 목록에는 한 번만 적는다
  const noted = useRef(new Set<string>());
  const queue = useWorkScanQueue<{ barcode: string }>(async (input, id) => {
    // 박스를 다 뺀 스캔 뒤에 줄 서 있던 스캔 — 보내지 않되, 손에 든 상품을 바구니에 넣지 않게 알린다
    if (done.current) {
      onAlert(ALREADY_EXITED_MESSAGE, input.barcode);
      return;
    }
    try {
      const result = await removeToReturnBin(api, {
        shipmentId: box.shipmentId,
        ...input,
        idempotencyKey: id,
      });
      setRemovals(result.removals);
      if (!noted.current.has(id)) {
        noted.current.add(id);
        onRemoved(result.removedSkuName ?? input.barcode);
      }
      if (result.exited) {
        done.current = true;
        onDone(box, result.exitTo);
      }
    } catch (error) {
      const race = await explainRemovalConflict(api, {
        trackingNo: box.trackingNo,
        warehouseId: box.warehouseId ?? warehouseId ?? '',
        before: removalsRef.current,
        skuId: lineOfBarcode(box.lines, input.barcode)?.skuId ?? null,
        error,
      });

      if (race) {
        setRemovals(race.removals);
        if (race.kind === 'drained') done.current = true;
        onAlert(race.message, input.barcode);
      } else onAlert(errorMessage(error, 'outbound'), input.barcode);

      if (!(error instanceof ApiError && error.outcome === 'rejected'))
        throw error;
    }
  }, `withdraw:${box.shipmentId}`);
  const rows = withdrawalRows(removals);
  const started = useRef(
    new Map(withdrawalRows(box.removals).map((row) => [row.key, row.qty]))
  );
  const cartOnly = rows.length > 0 && rows.every((row) => row.onCart);

  const take = (code: string) => {
    if (done.current) return onAlert(ALREADY_EXITED_MESSAGE, code);
    // 앞 스캔의 결과를 모르는 채 같은 상품을 또 찍으면 한 개가 두 번 빠진다
    if (!queue.ready || queue.error())
      return onAlert(INTAKE_BLOCKED_MESSAGE, code);
    if (isReturnBinCode(code))
      return onAlert('바구니 바코드예요 — 뺄 상품을 찍어 주세요.', code);
    if (cartOnly)
      return onAlert(
        '상자에서 뺄 상품은 없어요. 카트 몫은 분류대에서 빠져요.',
        code
      );
    queue.enqueue({ barcode: code });
  };

  // 부모가 상품 스캔·내려놓기에 쓰는 손잡이(InspectWork 와 같은 규칙 — 커밋 뒤에 건다)
  useEffect(() => {
    const own: BoxWorkHandle = {
      shipmentId: box.shipmentId,
      seq,
      accept: take,
      disarm: () => {},
      settle: () => queue.settle(),
    };
    handleRef.current = own;
    return () => {
      if (handleRef.current === own) handleRef.current = null;
    };
  });

  const now = rows.find((row) => !row.onCart) ?? null;

  return (
    <WorkFrame
      intake={queue.ready && !queue.error() ? 'open' : 'blocked'}
      scan={<BarcodeInput label="상품 바코드 직접 입력" onSubmit={take} />}
      meta={
        <ShipmentMeta
          work="출고"
          trackingNo={box.trackingNo}
          recipient={box.recipientMasked}
          carrier={box.carrier}
          ownerName={box.ownerName}
        />
      }
      sentence={
        <>
          {alert ? (
            <AlertLine alert={alert} />
          ) : (
            <WorkSentence
              note={
                cause === 'short-pick' ? (
                  <>
                    <strong className="font-semibold">결품을 등록했어요</strong>
                    {
                      ' · 이 상자는 배치에서 빠져요. 담은 상품을 꺼내 찍고 되돌림 바구니에 넣어 주세요.'
                    }
                  </>
                ) : (
                  '꺼낸 상품을 찍고 되돌림 바구니에 넣어 주세요.'
                )
              }
            >
              담은 상품을 빼세요
            </WorkSentence>
          )}
          {queue.error() ? (
            <QueueTrouble
              storage={!!queue.storageError()}
              onRetry={() => void queue.retryHead().catch(() => {})}
            />
          ) : null}
        </>
      }
      list={
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
          <h3 className="shrink-0 border-b border-[#e4e4e7] px-[22px] py-4 text-[15px] font-semibold text-[#3f3f46]">
            뺄 상품
            <span className="ml-2 text-xs font-normal text-[#71717a]">
              뺀 수 / 뺄 수
            </span>
          </h3>
          <ul aria-label="뺄 상품" className="min-h-0 flex-1 overflow-auto">
            {rows.map((row) => {
              const total = Math.max(
                row.qty,
                started.current.get(row.key) ?? 0
              );

              return (
                <li
                  key={row.key}
                  aria-current={row === now ? 'true' : undefined}
                  className={cn(
                    'flex h-[72px] items-center justify-between border-b border-[#f0f0f1] px-[22px] text-[17px] last:border-b-0',
                    row === now && 'rounded-lg border-[3px] border-[#1d4ed8]',
                    row.onCart && 'text-[#71717a]'
                  )}
                >
                  <span className="font-semibold">
                    {row.label}
                    {row.onCart ? (
                      <span className="ml-2 rounded bg-[#f4f4f5] px-2 py-0.5 text-sm font-medium">
                        카트
                      </span>
                    ) : null}
                  </span>
                  <span className="text-2xl font-bold tabular-nums">
                    {total - row.qty}
                    <span className="text-base font-normal text-[#71717a]">
                      {` / ${total}`}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      }
      side={
        <>
          <section
            aria-label="지금 뺄 상품"
            className="flex shrink-0 flex-col gap-3 rounded-xl border border-[#e4e4e7] bg-white p-6"
          >
            {now ? (
              <>
                <div className="text-[34px] leading-tight font-black text-[#1d4ed8] tabular-nums">
                  {now.locationCode}
                </div>
                <strong className="text-xl font-bold break-keep">
                  {now.skuName}
                </strong>
                <div className="text-lg font-semibold text-[#3f3f46]">
                  {now.qty}개 빼면 돼요
                </div>
              </>
            ) : (
              <div className="text-xl font-bold text-[#3f3f46]">
                상자에서 뺄 상품은 없어요
              </div>
            )}
          </section>
          <RecentList entries={recent} grow />
        </>
      }
      actions={<ScreenActions ids={[INSPECTION_ACTIONS.putDown.id]} />}
    />
  );
}
