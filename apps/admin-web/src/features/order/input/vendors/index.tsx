'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CanOpen } from '@/components/auth/can';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { CHANNEL_SITE } from '@/components/common/channel-cell';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import { MISMATCH_LIST_PATH } from '@/features/order/stall-board/collect-cell';
import { useCan, usePermissionCheck } from '@/hooks/use-permission';
import type {
  CollectedChannel,
  ManualOrderVendor,
  OrderInputCount,
} from '@/lib/api/domains/orders/order-inputs.client';
import { useRunOrderCollection } from '@/lib/services/channel/mutations';
import {
  useMismatchSummary,
  useQuarantineSummary,
} from '@/lib/services/channel/queries';
import { useCreateSalesOrder } from '@/lib/services/orders';
import {
  useManualOrderVendorCategories,
  useManualOrderVendors,
  useOrderInputSummary,
  useRefreshOrderInputs,
  useSaveManualOrderVendor,
  useSaveOrderColumnMapping,
} from '@/lib/services/orders/order-inputs';
import { cn } from '@/lib/utils/ui';
import { addedOrderNoOf, openOrderInputWindow } from '../add-window/add-window';
import { ColumnMappingDialog } from '../column-mapping';
import { historyHref, NO_VENDOR, todayKst, uploadHref } from '../input-links';
import {
  CountBar,
  HelpTip,
  INPUT_BUTTON,
  INPUT_BUTTON_OUTLINE,
  INPUT_BUTTON_PRIMARY,
  INPUT_FIELD,
  INPUT_TABLE,
  InputFrame,
  InputRow,
  InputRows,
  LoadFailed,
  SearchButton,
} from '../input-ui';
import { VendorMark, VendorShortcut } from '../vendor-mark';
import { AlreadyInDialog } from '../already-in-dialog';
import {
  PULL_BUSY_GUIDE,
  PULL_BUSY_TITLE,
  autoCollectText,
  lastRunText,
  pullBusyText,
  stoppedCollections,
  stoppedText,
} from './collection-view';
import { usePullOrders } from './use-pull-orders';
import { CategoryDialog } from './category-dialog';
import { VendorDialog } from './vendor-dialog';

const CATEGORY_VALUE = 'category:';

const AUTO: {
  channel: CollectedChannel;
  ack: string;
  statuses: string[];
}[] = [
  {
    channel: 'medusa',
    ack: '해당 없음',
    statuses: [
      '결제완료 (수정일자 기준)',
      '입금 전 무통장 주문과 환불 신청한 주문은 가져오지 않습니다.',
    ],
  },
  {
    channel: 'naver',
    ack: '사용안함',
    statuses: [
      '결제완료, 배송중, 배송완료, 구매확정 (변경일자 기준)',
      '취소 요청 중인 주문은 가져오지 않습니다.',
    ],
  },
  {
    channel: 'coupang',
    ack: '사용중',
    statuses: [
      '결제완료 (최근 31일 주문)',
      '가져온 주문은 상품준비중으로 넘깁니다.',
      '상품준비중 주문은 이미 가져온 주문의 변경만 반영합니다.',
    ],
  },
];

const COLUMNS = [38, 76, 0, 92, 116, 84, 120, 70, 132, 0];

export default function OrderInputTemplate() {
  const [category, setCategory] = useState('all');
  const [draftDate, setDraftDate] = useState(() => todayKst());
  const [date, setDate] = useState(draftDate);
  const [selected, setSelected] = useState<ReadonlySet<CollectedChannel>>(
    new Set()
  );
  const [message, setMessage] = useState('');
  const [vendorDialog, setVendorDialog] = useState<{
    vendor: ManualOrderVendor | null;
  } | null>(null);
  const [mapping, setMapping] = useState<{ vendorId: string } | null>(null);

  const [categoryOpen, setCategoryOpen] = useState(false);

  const { canRun } = usePermissionCheck();
  const canPull = canRun(useRunOrderCollection);
  const canSaveVendor = canRun(useSaveManualOrderVendor);
  const canSaveMapping = canRun(useSaveOrderColumnMapping);
  const canCreate = canRun(useCreateSalesOrder);
  const channelRead = useCan(['channel.account.read']);
  const canReadChannel = channelRead.status === 'ready' && channelRead.allowed;

  const vendors = useManualOrderVendors();
  const categories = useManualOrderVendorCategories();
  const summary = useOrderInputSummary(date);
  const quarantine = useQuarantineSummary({ enabled: canReadChannel });
  const mismatch = useMismatchSummary({ enabled: canReadChannel });
  const { status, outcomes, isPulling, pull, busy, dismissBusy } =
    usePullOrders();
  const refreshInputs = useRefreshOrderInputs();

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const orderNo = addedOrderNoOf(event);

      if (orderNo) {
        setMessage(`주문 ${orderNo}을 저장했습니다.`);
        void refreshInputs();
      }
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [refreshInputs]);

  const checkedAt = new Date(status.dataUpdatedAt);
  const statusOf = (channel: CollectedChannel) =>
    status.data?.find((row) => row.channel === channel);
  const stopped = stoppedCollections(status.data ?? [], checkedAt);

  // 지운 분류를 보고 있었으면 전체로 본다
  const picked = category.startsWith(CATEGORY_VALUE)
    ? categories.data?.find(
        ({ id }) => id === category.slice(CATEGORY_VALUE.length)
      )
    : undefined;
  const shownCategory =
    category.startsWith(CATEGORY_VALUE) && !picked ? 'all' : category;
  const categoryName = (vendor: ManualOrderVendor) =>
    categories.data?.find(({ id }) => id === vendor.categoryId)?.name;
  const showAuto = shownCategory === 'all' || shownCategory === 'auto';
  const showExcel = shownCategory === 'all' || shownCategory === 'excel';
  const vendorCount = (id: string) =>
    summary.data?.vendors.find((row) => row.vendorId === id);
  const vendorRows = (vendors.data ?? []).filter((vendor) => {
    if (shownCategory === 'inactive') {
      return !vendor.isActive;
    }

    if (picked && vendor.categoryId !== picked.id) {
      return false;
    }

    return (showExcel || picked) && (vendor.isActive || vendorCount(vendor.id));
  });
  const autoCounts = AUTO.map(({ channel }) =>
    summary.data?.channels.find((row) => row.channel === channel)
  );
  const shown = [
    ...(showAuto ? autoCounts : []),
    ...vendorRows.map((vendor) => vendorCount(vendor.id)),
    ...(showExcel ? [summary.data?.unassigned] : []),
  ].flatMap((count) => (count ? [count] : []));
  const max = Math.max(0, ...shown.map((count) => count.orderCount));
  const total =
    shownCategory === 'all'
      ? summary.data?.total
      : {
          orderCount: shown.reduce((sum, row) => sum + row.orderCount, 0),
          amount: shown.reduce((sum, row) => sum + row.amount, 0),
        };

  const canPullChannel = (channel: CollectedChannel) =>
    statusOf(channel)?.active !== false && !isPulling(channel);
  const failedText = `수집 실패 ${countText(quarantine.data?.quarantined)}`;
  const selectable = AUTO.map(({ channel }) => channel);
  const allSelected = selectable.every((channel) => selected.has(channel));

  const toggle = (channel: CollectedChannel) =>
    setSelected((prev) => {
      const next = new Set(prev);

      if (!next.delete(channel)) {
        next.add(channel);
      }

      return next;
    });

  const pullSelected = () => {
    const channels = selectable.filter(
      (channel) => selected.has(channel) && canPullChannel(channel)
    );

    setMessage(
      selected.size === 0 ? '자동가져오기 할 판매처를 선택해 주세요.' : ''
    );
    pull(channels);
  };

  return (
    <InputFrame title="주문 입력" tab="input">
      <InputRows>
        <InputRow label="판매처분류">
          <select
            aria-label="판매처분류"
            className={cn(INPUT_FIELD, 'w-[150px]')}
            value={shownCategory}
            onChange={(e) => {
              setCategory(e.target.value);
              setSelected(new Set());
            }}
          >
            <option value="all">전체판매처분류</option>
            <option value="auto">자동 수집</option>
            <option value="excel">엑셀 입력</option>
            <option value="inactive">사용 안 하는 판매처</option>
            {categories.data && categories.data.length > 0 && (
              <optgroup label="판매처 분류">
                {categories.data.map(({ id, name }) => (
                  <option key={id} value={`${CATEGORY_VALUE}${id}`}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </InputRow>
        <InputRow label="주문일자">
          <input
            type="date"
            aria-label="주문일자"
            className={INPUT_FIELD}
            value={draftDate}
            onChange={(e) => setDraftDate(e.target.value || todayKst())}
          />
        </InputRow>
        <InputRow label="기능">
          {canCreate && (
            <button
              type="button"
              className={INPUT_BUTTON}
              onClick={openOrderInputWindow}
            >
              개별주문입력
            </button>
          )}
          {canSaveMapping && (
            <button
              type="button"
              className={INPUT_BUTTON}
              onClick={() => setMapping({ vendorId: '' })}
            >
              주문서엑셀설정
            </button>
          )}
          {canSaveVendor && (
            <>
              <button
                type="button"
                className={INPUT_BUTTON}
                onClick={() => setVendorDialog({ vendor: null })}
              >
                판매처추가
              </button>
              <button
                type="button"
                className={INPUT_BUTTON}
                onClick={() => setCategoryOpen(true)}
              >
                판매처 분류 관리
              </button>
            </>
          )}
          <button
            type="button"
            className={INPUT_BUTTON}
            disabled
            title="아직 쓸 수 없는 기능입니다."
          >
            입력변환키워드관리
          </button>
        </InputRow>
      </InputRows>
      <SearchButton
        onClick={() => {
          setDate(draftDate);
          void refreshInputs();
          void status.refetch();
        }}
      />

      {stopped.length > 0 && (
        <div
          role="alert"
          className="mb-2.5 border border-[#ebccd1] bg-[#f2dede] px-3.5 py-2.5 text-[#8c2f2d]"
        >
          {stopped.map((row) => (
            <p key={row.channel}>
              <b>{siteLabel(row.channel)} 수집이 멈췄습니다.</b>{' '}
              {stoppedText(row, checkedAt)} 자동을 눌러 다시 가져오거나 수집
              문제를 확인해 주세요.
            </p>
          ))}
        </div>
      )}

      <div className="border-b-2 border-b-[#066d9b] pb-2 text-[14px] font-bold">
        주문입력
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pt-3.5 pb-[18px]">
        {canPull && (
          <button
            type="button"
            className={INPUT_BUTTON_OUTLINE}
            onClick={pullSelected}
          >
            선택된 항목 자동가져오기
            {selected.size > 0 && ` (${selected.size})`}
          </button>
        )}
        <span
          className={cn(
            INPUT_BUTTON_OUTLINE,
            'hover:bg-white cursor-default gap-1.5'
          )}
        >
          수집 자동화 : 5분마다
          <HelpTip label="수집 자동화">
            {autoCollectText(status.data)}
            <br />
            기다리지 않고 바로 가져오려면 자동을 눌러 주세요.
            <br />
            스마트스토어, 쿠팡은 비활성이면 가져오지 않습니다.
          </HelpTip>
        </span>
        {canReadChannel && (
          <>
            <CanOpen
              screen="/mall/channel-listings"
              fallback={<span className={INPUT_BUTTON}>{failedText}</span>}
            >
              <Link href="/mall/channel-listings" className={INPUT_BUTTON}>
                {failedText}
              </Link>
            </CanOpen>
            <Link href={MISMATCH_LIST_PATH} className={INPUT_BUTTON}>
              채널과 어긋남 {countText(mismatch.data?.open)}
            </Link>
          </>
        )}
        <CanOpen screen="/order/stall-board">
          <Link
            href="/order/stall-board?stage=collect"
            className={INPUT_BUTTON}
          >
            수집 문제 확인
          </Link>
        </CanOpen>
        <span aria-live="polite" className="ml-1.5 font-bold">
          {message && <span className="mr-3">{message}</span>}
          {outcomes.map(({ ok, text }) => (
            <span key={text} className={cn('mr-3', !ok && 'text-[#b3261e]')}>
              {text}
            </span>
          ))}
        </span>
      </div>

      {status.isError && (
        <LoadFailed
          message="수집 상태를 확인하지 못했습니다."
          onRetry={() => void status.refetch()}
        />
      )}
      {summary.isError && (
        <LoadFailed
          message="입력건수를 불러오지 못했습니다."
          onRetry={() => void summary.refetch()}
        />
      )}
      {vendors.isError && (
        <LoadFailed
          message="판매처를 불러오지 못했습니다."
          onRetry={() => void vendors.refetch()}
        />
      )}

      <div className="overflow-x-auto">
        <table className={cn(INPUT_TABLE, 'min-w-[1150px] [&_th]:h-[52px]')}>
          <colgroup>
            {COLUMNS.map((width, i) => (
              <col key={i} style={width ? { width } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="자동 수집 판매처 모두 선택"
                  checked={allSelected}
                  disabled={!showAuto}
                  onChange={() =>
                    setSelected(new Set(allSelected ? [] : selectable))
                  }
                />
              </th>
              <th>바로가기</th>
              <th>판매처</th>
              <th>판매처 분류</th>
              <th>판매처 ID</th>
              <th>자동발주여부</th>
              <th>자동주문입력</th>
              <th>수동입력</th>
              <th>설정</th>
              <th>입력건수 (금액)</th>
            </tr>
          </thead>
          <tbody>
            {showAuto &&
              AUTO.map(({ channel, ack, statuses }, i) => {
                const last = lastRunText(statusOf(channel), checkedAt);
                const site = CHANNEL_SITE[channel];
                const pulling = isPulling(channel);

                return (
                  <tr key={channel}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${siteLabel(channel)} 선택`}
                        checked={selected.has(channel)}
                        onChange={() => toggle(channel)}
                      />
                    </td>
                    <td>
                      {site ? (
                        <a href={site} target="_blank" rel="noreferrer">
                          <VendorMark
                            kind={channel}
                            label={siteLabel(channel)}
                          />
                        </a>
                      ) : (
                        <VendorMark kind={channel} label={siteLabel(channel)} />
                      )}
                    </td>
                    <td className="font-bold text-[#00427a]">
                      {siteLabel(channel)}
                    </td>
                    <td>-</td>
                    <td>-</td>
                    <td>{ack}</td>
                    <td>
                      {canPull && (
                        <button
                          type="button"
                          className={INPUT_BUTTON_PRIMARY}
                          disabled={!canPullChannel(channel)}
                          onClick={() => {
                            setMessage('');
                            pull([channel]);
                          }}
                        >
                          {pulling ? '가져오는 중' : '자동'}
                        </button>
                      )}
                      <span
                        className={cn(
                          'mt-[3px] block text-[11px]',
                          last.bad && 'font-bold text-[#b3261e]'
                        )}
                        title={statusOf(channel)?.lastErrorMessage ?? undefined}
                      >
                        {last.text}
                      </span>
                    </td>
                    <td />
                    <td>
                      <Popover>
                        <PopoverTrigger asChild>
                          <button type="button" className={INPUT_BUTTON}>
                            주문상태
                          </button>
                        </PopoverTrigger>
                        <PopoverContent
                          align="end"
                          className="w-[230px] space-y-1 rounded-[3px] border-[#999] bg-white p-2 text-[12px] text-[#00427a]"
                        >
                          {statuses.map((line) => (
                            <p key={line}>{line}</p>
                          ))}
                        </PopoverContent>
                      </Popover>
                    </td>
                    <CountCell
                      count={autoCounts[i]}
                      max={max}
                      href={historyHref({ date, channel })}
                    />
                  </tr>
                );
              })}
            {vendorRows.map((vendor) => (
              <tr key={vendor.id}>
                <td />
                <td>
                  <VendorShortcut vendor={vendor} />
                </td>
                <td className="font-bold text-[#00427a]">
                  {vendor.name}
                  {!vendor.isActive && (
                    <span className="block text-[11px] font-normal text-[#666]">
                      사용 안 함
                    </span>
                  )}
                </td>
                <td>{categoryName(vendor) ?? '-'}</td>
                <td className="break-all">{vendor.loginId || '-'}</td>
                <td>미지원</td>
                <td />
                <td>
                  {vendor.isActive && canCreate && (
                    <Link href={uploadHref(vendor.id)} className={INPUT_BUTTON}>
                      수동
                    </Link>
                  )}
                </td>
                <td>
                  <div className="flex flex-wrap justify-center gap-1">
                    {canSaveVendor && (
                      <button
                        type="button"
                        aria-label={`${vendor.name} 수정`}
                        className={INPUT_BUTTON}
                        onClick={() => setVendorDialog({ vendor })}
                      >
                        수정
                      </button>
                    )}
                    {canSaveMapping && (
                      <button
                        type="button"
                        aria-label={`${vendor.name} 열설정`}
                        className={INPUT_BUTTON}
                        onClick={() => setMapping({ vendorId: vendor.id })}
                      >
                        열설정
                      </button>
                    )}
                  </div>
                </td>
                <CountCell
                  count={vendorCount(vendor.id) ?? (summary.data && ZERO)}
                  max={max}
                  href={historyHref({
                    date,
                    channel: '3pl',
                    vendorId: vendor.id,
                  })}
                />
              </tr>
            ))}
            {showExcel && (
              <tr>
                <td />
                <td>
                  <VendorMark kind="direct" label="직접 입력" />
                </td>
                <td className="font-bold text-[#00427a]">수기·사유 주문</td>
                <td>-</td>
                <td>-</td>
                <td>미지원</td>
                <td />
                <td />
                <td />
                <CountCell
                  count={summary.data?.unassigned}
                  max={max}
                  href={historyHref({
                    date,
                    channel: '3pl',
                    vendorId: NO_VENDOR,
                  })}
                />
              </tr>
            )}
          </tbody>
        </table>
        <div className="flex min-w-[1150px] justify-end gap-6 border border-t-0 border-[#cecece] bg-[#f8f8f8] p-3.5 text-[14px] font-bold">
          <span>
            {shownCategory === 'all' ? '전체 주문 합계' : '선택한 분류 합계'}
          </span>
          <span>{summary.data ? `${won(total?.amount ?? 0)}원` : '-'}</span>
          <span>{summary.data ? `${won(total?.orderCount ?? 0)}건` : '-'}</span>
        </div>
      </div>

      {vendorDialog && (
        <VendorDialog
          vendor={vendorDialog.vendor}
          onClose={() => setVendorDialog(null)}
        />
      )}
      {categoryOpen && (
        <CategoryDialog onClose={() => setCategoryOpen(false)} />
      )}
      {mapping && (
        <ColumnMappingDialog
          initialVendorId={mapping.vendorId}
          onClose={() => setMapping(null)}
        />
      )}
      {busy && (
        <AlreadyInDialog
          title={PULL_BUSY_TITLE}
          {...pullBusyText(busy)}
          guide={PULL_BUSY_GUIDE}
          onClose={dismissBusy}
        />
      )}
    </InputFrame>
  );
}

const ZERO: OrderInputCount = { orderCount: 0, amount: 0 };

const won = (value: number) => value.toLocaleString('ko-KR');

const countText = (count: number | undefined) =>
  count === undefined ? '-' : `${count.toLocaleString('ko-KR')}건`;

function CountCell({
  count,
  max,
  href,
}: {
  count: OrderInputCount | undefined;
  max: number;
  href: string;
}) {
  if (!count) {
    return <td>-</td>;
  }

  return (
    <td>
      <div className="flex items-center gap-2">
        <Link
          href={href}
          className="w-[130px] shrink-0 text-center text-[#00427a] hover:underline"
        >
          {won(count.orderCount)}건 ({won(count.amount)}원)
        </Link>
        <CountBar count={count.orderCount} max={max} />
        <b className="whitespace-nowrap">{won(count.orderCount)}건</b>
      </div>
    </td>
  );
}
