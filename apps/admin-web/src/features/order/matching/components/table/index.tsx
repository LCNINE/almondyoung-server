'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CanOpen } from '@/components/auth/can';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import type { OrderLineGroupDto } from '@/lib/types/dto/matching';
import type { ManualOrderVendorSite } from '@/lib/api/domains/orders/order-inputs.client';
import { Skeleton } from '@/components/ui/skeleton';
import { useVariantsBatch } from '@/lib/services/products';
import type { BatchVariantInfo } from '@/lib/api/domains/products/variants.client';
import {
  useChangeMatchingStrategy,
  useResolveMatching,
  useUpsertVariantMatching,
} from '@/lib/services/matching';
import { usePermissionCheck } from '@/hooks/use-permission';
import { VendorMark, siteMark } from '../../../input/vendor-mark';
import { VENDOR_SITE_GROUPS } from '../../../input/vendor-sites';
import {
  ExistingLinesDialog,
  useExistingLinesFollowUp,
} from '../../../line-composition/components/existing-lines-dialog';
import { matchingRowTarget } from '../../../line-composition/line-composition-view';
import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { cn } from '@/lib/utils/cn';
import { StockLinkDialog, type StockLinkTarget } from '../stock-link-dialog';
import {
  BODY_CELL,
  COUNT_LINK,
  HEAD_CELL,
  MUTED,
  SMALL_BUTTON,
} from '../mockup-styles';
import { GroupOrders, type MatchingLineFilters } from './group-orders';

interface MatchingTableProps {
  groups: OrderLineGroupDto[];
  lineFilters: MatchingLineFilters;
  isLoading: boolean;
  error: Error | null;
}

const COLUMN_COUNT = 5;
const SKELETON_ROWS = 8;

const CHANNEL_MARKS: Record<string, string> = {
  medusa: 'medusa',
  naver: 'naver',
  coupang: 'coupang',
};

const CHANNEL_NAMES: Record<string, string> = {
  medusa: '자사몰',
  naver: '스마트스토어',
  coupang: '쿠팡',
  '3pl': '수기·기타',
};

const groupKey = (group: OrderLineGroupDto): string =>
  `${group.salesChannel}|${group.manualVendor?.id ?? 'none'}|${group.variantId}`;

const vendorName = (group: OrderLineGroupDto): string =>
  group.manualVendor?.name ??
  CHANNEL_NAMES[group.salesChannel] ??
  group.salesChannel;

const VENDOR_SITES: string[] = VENDOR_SITE_GROUPS.flatMap((g) =>
  g.sites.map((site) => site.value)
);

function isManualVendorSite(site: string): site is ManualOrderVendorSite {
  return VENDOR_SITES.includes(site);
}

export function groupLine(group: OrderLineGroupDto): OrderLineDto {
  return {
    id: groupKey(group),
    variantId: group.variantId,
    productName: group.productName,
    quantity: group.quantity,
    salesOrderId: '',
    channelOrderId: '',
    salesChannel: group.salesChannel,
    orderDate: group.latestOrderDate,
    channelProductId: group.channelProductId,
    manualVendorId: group.manualVendor?.id,
    matchingId: group.matchingId,
    matchingStatus: group.matchingStatus,
    matchingStrategy: group.matchingStrategy,
    matchedSkus: group.matchedSkus,
  };
}

function VendorCell({ group }: { group: OrderLineGroupDto }) {
  const name = vendorName(group);
  const site = group.manualVendor?.site ?? '';

  return (
    <div className="flex flex-col items-center">
      {group.manualVendor && isManualVendorSite(site) ? (
        <VendorMark kind={siteMark(site)} label={name} />
      ) : (
        <VendorMark
          kind={CHANNEL_MARKS[group.salesChannel] ?? 'etc'}
          label={name}
        />
      )}
      <div className="mt-1 font-bold text-[#1e3a5f]">{name}</div>
    </div>
  );
}

function OutgoingStock({
  group,
  sameProductVendors,
  onConnect,
}: {
  group: OrderLineGroupDto;
  sameProductVendors: string[];
  onConnect?: () => void;
}) {
  const matched = group.matchingStatus === 'matched';
  const linked =
    matched &&
    group.matchingStrategy === 'variant' &&
    group.matchedSkus.length > 0;
  const voided = matched && group.matchingStrategy === 'void';

  return (
    <>
      {linked ? (
        <>
          {group.matchedSkus.map((sku) => (
            <div key={sku.skuId}>
              <b className="text-[#1e3a5f]">{sku.skuName}</b> ×{sku.quantity}
              {sku.skuCode && (
                <span className={cn(MUTED, 'ml-1')}>
                  [바코드 {sku.skuCode}]
                </span>
              )}
            </div>
          ))}
          {onConnect && (
            <button
              type="button"
              className={cn(SMALL_BUTTON, 'mt-1')}
              onClick={onConnect}
            >
              수정
            </button>
          )}
        </>
      ) : voided ? (
        <div>
          <span>재고 안 쓰는 상품</span>
          {onConnect && (
            <button
              type="button"
              className={cn(SMALL_BUTTON, 'ml-1.5')}
              onClick={onConnect}
            >
              수정
            </button>
          )}
        </div>
      ) : (
        <div>
          <b className="text-[#c00]">재고 연결 안 됨</b>
          {onConnect && (
            <button
              type="button"
              className={cn(SMALL_BUTTON, 'ml-1.5')}
              onClick={onConnect}
            >
              재고 상품 연결
            </button>
          )}
        </div>
      )}
      {sameProductVendors.length > 0 && (
        <div className={cn(MUTED, 'mt-1')}>
          같은 상품: {sameProductVendors.join(', ')} 줄도 같이 바뀜
        </div>
      )}
    </>
  );
}

function GroupRow({
  group,
  displayName,
  optionLabel,
  productCode,
  sameProductVendors,
  expanded,
  lineFilters,
  onToggle,
  onConnect,
  onOverride,
}: {
  group: OrderLineGroupDto;
  displayName: string;
  optionLabel: string;
  productCode: string;
  sameProductVendors: string[];
  expanded: boolean;
  lineFilters: MatchingLineFilters;
  onToggle: () => void;
  onConnect?: () => void;
  onOverride: (line: OrderLineDto) => void;
}) {
  return (
    <>
      <tr>
        <td className={cn(BODY_CELL, 'text-center')}>
          <VendorCell group={group} />
        </td>
        <td className={cn(BODY_CELL, 'text-center')}>{productCode}</td>
        <td className={BODY_CELL}>
          {displayName}
          <div className={MUTED}>{optionLabel}</div>
        </td>
        <td className={BODY_CELL}>
          <OutgoingStock
            group={group}
            sameProductVendors={sameProductVendors}
            onConnect={onConnect}
          />
        </td>
        <td className={cn(BODY_CELL, 'border-r-0 text-center')}>
          <button
            type="button"
            className={COUNT_LINK}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {group.lineCount}건 {expanded ? '⌃' : '⌄'}
          </button>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td
            colSpan={COLUMN_COUNT}
            className={cn(BODY_CELL, 'border-r-0 bg-[#f8f8f8] px-3 pt-2 pb-3')}
          >
            <GroupOrders
              group={group}
              lineFilters={lineFilters}
              onOverride={onOverride}
            />
          </td>
        </tr>
      )}
    </>
  );
}

const productText = (
  variantInfo: BatchVariantInfo | undefined,
  group: OrderLineGroupDto
) => ({
  displayName: variantInfo?.masterName || group.productName,
  optionLabel:
    variantInfo?.optionLabel ||
    (variantInfo?.variantName !== variantInfo?.variantCode
      ? variantInfo?.variantName
      : undefined) ||
    '옵션 없음',
  productCode:
    (group.salesChannel === 'medusa'
      ? variantInfo?.variantCode
      : group.channelProductId || variantInfo?.variantCode) || '-',
});

export function MatchingTable({
  groups,
  lineFilters,
  isLoading,
  error,
}: MatchingTableProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [linkTarget, setLinkTarget] = useState<StockLinkTarget | null>(null);

  const followUp = useExistingLinesFollowUp();
  const { canRun } = usePermissionCheck();
  const canConnect = canRun(
    useResolveMatching,
    useUpsertVariantMatching,
    useChangeMatchingStrategy
  );
  const isOrderNumberSearch =
    lineFilters.keywordType === 'orderNumber' && !!lineFilters.keyword?.trim();

  const variantIds = useMemo(
    () => [...new Set(groups.map((g) => g.variantId).filter(Boolean))],
    [groups]
  );
  const { data: variantMap } = useVariantsBatch(variantIds);

  const groupsByVariant = useMemo(() => {
    const map = new Map<string, OrderLineGroupDto[]>();

    for (const group of groups) {
      map.set(group.variantId, [...(map.get(group.variantId) ?? []), group]);
    }

    return map;
  }, [groups]);

  const sameProductVendors = (group: OrderLineGroupDto): string[] =>
    (groupsByVariant.get(group.variantId) ?? [])
      .filter((other) => groupKey(other) !== groupKey(group))
      .map(vendorName);

  const toggle = (key: string) => {
    const next = new Set(expandedKeys);

    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }

    setExpandedKeys(next);
  };

  if (error) {
    return (
      <div className="border-t-2 border-t-[#066d9b] py-8 text-center text-[13px] text-[#c00]">
        오류가 발생했습니다: {error.message}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1000px] border-collapse">
        <thead>
          <tr>
            <th className={cn(HEAD_CELL, 'w-[150px]')}>판매처</th>
            <th className={cn(HEAD_CELL, 'w-[110px]')}>판매처상품코드</th>
            <th className={HEAD_CELL}>판매처상품명 / 옵션</th>
            <th className={HEAD_CELL}>나가는 재고 상품</th>
            <th className={cn(HEAD_CELL, 'w-20 border-r-0')}>건수</th>
          </tr>
        </thead>
        {isLoading ? (
          <tbody>
            {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
              <tr key={`skeleton-${i}`}>
                <td className={BODY_CELL}>
                  <Skeleton className="mx-auto h-8 w-24" />
                </td>
                <td className={BODY_CELL}>
                  <Skeleton className="mx-auto h-4 w-20" />
                </td>
                <td className={BODY_CELL}>
                  <Skeleton className="mb-1 h-4 w-48" />
                  <Skeleton className="h-3 w-24" />
                </td>
                <td className={BODY_CELL}>
                  <Skeleton className="h-6 w-40" />
                </td>
                <td className={cn(BODY_CELL, 'border-r-0')}>
                  <Skeleton className="mx-auto h-4 w-10" />
                </td>
              </tr>
            ))}
          </tbody>
        ) : groups.length === 0 ? (
          <tbody>
            <tr>
              <td
                colSpan={COLUMN_COUNT}
                className={cn(BODY_CELL, 'border-r-0 py-[30px] text-center')}
              >
                {isOrderNumberSearch ? (
                  <div className="flex flex-col items-center gap-2">
                    <span>
                      현재 조건에서 주문번호와 일치하는 상품이 없습니다.
                    </span>
                    <span>
                      주문번호와 주문 상태를 확인한 뒤 다시 검색해 주세요.
                    </span>
                    <div className="flex flex-wrap justify-center gap-x-4 gap-y-2">
                      <CanOpen screen="/order/history">
                        <Link
                          href="/order/history"
                          className="text-[#066d9b] underline"
                        >
                          주문내역에서 확인
                        </Link>
                      </CanOpen>
                      <CanOpen screen="/cs">
                        <Link href="/cs" className="text-[#066d9b] underline">
                          CS에서 주문 찾기
                        </Link>
                      </CanOpen>
                    </div>
                  </div>
                ) : (
                  '검색 결과가 없습니다. 조건을 바꾸고 다시 검색해 주세요.'
                )}
              </td>
            </tr>
          </tbody>
        ) : (
          groups.map((group) => {
            const key = groupKey(group);
            const { displayName, optionLabel, productCode } = productText(
              variantMap?.get(group.variantId),
              group
            );
            const label = `${vendorName(group)} · ${displayName} (${optionLabel})`;

            return (
              <tbody key={key}>
                <GroupRow
                  group={group}
                  displayName={displayName}
                  optionLabel={optionLabel}
                  productCode={productCode}
                  sameProductVendors={sameProductVendors(group)}
                  expanded={expandedKeys.has(key)}
                  lineFilters={lineFilters}
                  onToggle={() => toggle(key)}
                  onConnect={
                    canConnect
                      ? () =>
                          setLinkTarget({
                            mode: 'variant',
                            line: groupLine(group),
                            label,
                            searchSeed: displayName,
                          })
                      : undefined
                  }
                  onOverride={(line) =>
                    setLinkTarget({
                      mode: 'line',
                      target: matchingRowTarget(line),
                      label: `${label} · 주문 ${formatCustomerOrderNo(line.displayOrderNo, line.orderDate, line.channelOrderId)}`,
                      searchSeed: displayName,
                    })
                  }
                />
              </tbody>
            );
          })
        )}
      </table>

      {linkTarget && (
        <StockLinkDialog
          key={
            linkTarget.mode === 'line'
              ? linkTarget.target.salesOrderLineId
              : linkTarget.line.id
          }
          target={linkTarget}
          onSaved={followUp.check}
          onClose={() => setLinkTarget(null)}
        />
      )}

      {followUp.state && (
        <ExistingLinesDialog
          key={followUp.state.variantId}
          state={followUp.state}
          onClose={followUp.close}
        />
      )}
    </div>
  );
}
