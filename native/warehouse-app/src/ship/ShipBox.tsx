import { useEffect, useMemo, useRef } from 'react';
import { SCAN_STORAGE_MESSAGE } from '../core/hardware/scan/useWorkScanQueue';
import {
  formatTrackingNo,
  inspectionRows,
  inspectionTotals,
  splitShareLines,
} from '../domains/outbound/inspection';
import type { ShipmentByWaybill } from '../domains/outbound/types';
import {
  useInspectionBox,
  type InspectionBoxEvents,
  type SettleOutcome,
  UNCERTAIN_SCAN_MESSAGE,
} from '../station/outbound/useInspectionBox';
import { ShipTables } from './ShipTables';

export interface ShipBoxHandle {
  shipmentId: string;
  accept(code: string): boolean;
  blockedMessage(): string;
  idle(): boolean;
  forceOut(): boolean;
  /** 스캔목록 삭제. 받을 수 없으면 바로 'blocked' */
  reset(): Promise<'done' | 'failed' | 'blocked'>;
  settle(): Promise<SettleOutcome>;
}

export type ShipStatus = 'inspect' | 'shipped';

export function ShipBox({
  box,
  seq,
  status,
  autoForce,
  canAutoForce,
  eventsFor,
  onHandle,
  onScanned,
}: {
  box: ShipmentByWaybill;
  seq: number;
  status: ShipStatus;
  autoForce: boolean;
  canAutoForce(): boolean;
  eventsFor(seq: number): InspectionBoxEvents;
  onHandle(handle: ShipBoxHandle | null, shipmentId: string): void;
  onScanned(scanned: number): void;
}) {
  const events = useMemo(() => eventsFor(seq), [eventsFor, seq]);
  const work = useInspectionBox(box, events);
  const workRef = useRef(work);
  workRef.current = work;

  useEffect(() => {
    onHandle(
      {
        shipmentId: box.shipmentId,
        accept: (code) => workRef.current.accept(code, 1),
        blockedMessage: () => workRef.current.blockedMessage(),
        idle: () => workRef.current.idle,
        forceOut: () => {
          if (!workRef.current.idle) return false;

          void workRef.current.forceOut();

          return true;
        },
        reset: async () => {
          if (!workRef.current.idle) return 'blocked';

          return (await workRef.current.reset()) ? 'done' : 'failed';
        },
        settle: () => workRef.current.settle(),
      },
      box.shipmentId
    );

    return () => onHandle(null, box.shipmentId);
  }, [box.shipmentId, onHandle]);

  const forced = useRef(false);
  useEffect(() => {
    if (
      !autoForce ||
      forced.current ||
      !work.idle ||
      status !== 'inspect' ||
      !canAutoForce()
    )
      return;

    forced.current = true;
    void work.forceOut();
  }, [autoForce, work, status, canAutoForce]);

  const rows = inspectionRows(box.lines, work.progress);
  const totals = inspectionTotals(rows);
  const split = splitShareLines(box.split);

  useEffect(() => onScanned(totals.scanned), [onScanned, totals.scanned]);

  return (
    <>
      <ShipInfo
        intake={work.intakeBlocked ? 'blocked' : 'open'}
        status={status}
        trackingNo={formatTrackingNo(box.trackingNo)}
        recipient={box.recipientMasked}
        carrier={box.carrier}
        address={box.recipientAddressMasked ?? null}
        phone={box.recipientPhoneMasked ?? null}
        amount={box.orderAmount ?? null}
        note={box.deliveryNote ?? null}
        owner={box.ownerName ?? null}
        split={split ? `${split.title} · ${split.detail}` : null}
      />
      {work.queueError ? (
        <div
          role="alert"
          className="flex items-center gap-3 px-1 text-[15px] font-semibold text-[#ff3b30]"
        >
          ⚠︎ {work.storageError ? SCAN_STORAGE_MESSAGE : UNCERTAIN_SCAN_MESSAGE}
          <button
            type="button"
            className="ship-btn"
            onClick={() => void work.retryHead().catch(() => {})}
          >
            처리 내역 확인
          </button>
        </div>
      ) : null}
      <ShipTables
        rows={rows}
        totals={totals}
        current={work.lastScan?.shipmentLineId ?? null}
      />
    </>
  );
}

const STATUS_DOT: Record<ShipStatus | 'ready', string> = {
  ready: 'bg-[#c7c7cc]',
  inspect: 'bg-[#007aff]',
  shipped: 'bg-[#34c759]',
};
const STATUS_TEXT: Record<ShipStatus | 'ready', string> = {
  ready: '준비',
  inspect: '검수 중',
  shipped: '출고완료',
};

export function ShipInfo({
  intake,
  status,
  trackingNo,
  recipient,
  carrier,
  address,
  phone,
  amount,
  note,
  owner,
  split,
}: {
  intake?: 'blocked' | 'open';
  status: ShipStatus | 'ready';
  trackingNo?: string;
  recipient?: string;
  carrier?: string;
  address?: string | null;
  phone?: string | null;
  amount?: number | null;
  note?: string | null;
  owner?: string | null;
  split?: string | null;
}) {
  const extra = [
    address,
    phone,
    note ? `배송메모 ${note}` : null,
    owner,
    split,
  ].filter((value): value is string => Boolean(value));

  return (
    <section
      aria-label="송장"
      data-intake={intake}
      className="ship-card flex flex-col gap-1.5 px-[18px] py-3.5"
    >
      <div className="flex flex-wrap items-center gap-3.5">
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium">
          <i
            className={`inline-block size-2 rounded-full ${STATUS_DOT[status]}`}
          />
          {STATUS_TEXT[status]}
        </span>
        {trackingNo ? (
          <h2 className="m-0 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">
            {trackingNo}
          </h2>
        ) : (
          <span className="text-[15px] text-[#86868b]">송장을 찍어 주세요</span>
        )}
        {recipient ? (
          <>
            <span className="h-5 w-px bg-black/15" />
            <span className="text-[15px] font-semibold">{recipient}</span>
            <span className="text-[15px] text-[#86868b]">{carrier}</span>
          </>
        ) : null}
        {amount != null ? (
          <span className="ml-auto text-[15px] font-semibold tabular-nums">
            {amount.toLocaleString('ko-KR')}원
          </span>
        ) : null}
      </div>
      {extra.length > 0 ? (
        <p className="m-0 flex flex-wrap gap-x-[22px] text-[14px] text-[#86868b]">
          {extra.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </p>
      ) : null}
    </section>
  );
}
