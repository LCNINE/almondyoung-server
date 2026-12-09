// src/features/order/history/components/filter-box/index.tsx
'use client';

import { Fragment, useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import { useQuery } from '@tanstack/react-query';
import { orders } from '@/lib/api/domains';
import { NO_VENDOR } from '@/features/order/input/input-links';
import { useManualOrderVendors } from '@/lib/services/orders/order-inputs';
import { useOrderHistoryFilter } from '../../contexts/filter.context';
import { LIST_SMALL } from '@/components/common/list-styles';
import { preparationText } from '../../utils/preparation-condition';
import type { QuickDateOption, KeywordType, OrderTypeFilter, OrderHistoryFilter } from '../../contexts/filter.context';

const QUICK_DATE_OPTIONS: { key: QuickDateOption; label: string; fromDays: number; toDays: number }[] = [
    { key: 'today',     label: '오늘',     fromDays: 0,  toDays: 0 },
    { key: 'yesterday', label: '어제',     fromDays: 1,  toDays: 1 },
    { key: 'week',      label: '일주일',   fromDays: 6,  toDays: 0 },
    { key: 'month',     label: '한달',     fromDays: 29, toDays: 0 },
    { key: '3m',        label: '3개월',    fromDays: 89, toDays: 0 },
    { key: 'custom',    label: '임의기간', fromDays: 0,  toDays: 0 },
];

const CHANNELS: { label: string; value: string }[] = [
    { label: '전체', value: '' },
    { label: '자사몰', value: 'medusa' },
    { label: '네이버 스마트스토어', value: 'naver' },
    { label: '쿠팡', value: 'coupang' },
    { label: '수기·기타', value: '3pl' },
];

const KEYWORD_TYPES: KeywordType[] = ['통합검색', '주문번호', '수령자', '연락처', '상품명'];

const TYPE_OPTIONS: { value: OrderTypeFilter; label: string }[] = [
    { value: 'pending',   label: '주문 미확정' },
    { value: 'unmatched', label: '매칭안됨' },
    { value: 'direct',    label: '직배송' },
    { value: 'all',       label: '전체' },
];

// 정렬은 표 위에서 바꾼다. 여기 든 옛 값으로 덮지 않는다
const withoutSort = ({ sort: _sort, ...rest }: OrderHistoryFilter): Partial<OrderHistoryFilter> => rest;

export default function FilterBox() {
    const { filter, setFilter, triggerSearch, urlVersion } = useOrderHistoryFilter();
    const [local, setLocal] = useState(filter);
    // 주소가 바뀌어 조건이 다시 정해졌을 때만 입력칸을 그 조건으로 맞춘다(검색 전 입력은 지키고)
    const [shownVersion, setShownVersion] = useState(urlVersion);
    if (shownVersion !== urlVersion) {
        setShownVersion(urlVersion);
        setLocal(filter);
    }

    const applyQuickDate = (opt: (typeof QUICK_DATE_OPTIONS)[number]) => {
        if (opt.key === 'custom') {
            setLocal((prev) => ({ ...prev, quickDate: 'custom' }));
            return;
        }
        const to = dayjs().subtract(opt.toDays, 'day').format('YYYY-MM-DD');
        const from = dayjs().subtract(opt.fromDays, 'day').format('YYYY-MM-DD');
        const next = { ...local, quickDate: opt.key, dateFrom: from, dateTo: to };
        setLocal(next);
        // 빠른 일자 선택은 즉시 조회 (검색 버튼 재클릭 불필요)
        setFilter(withoutSort(next));
        triggerSearch();
    };

    const clearInput = (key: 'manualVendorId' | 'manualInputBatchId' | 'preparation') => {
        setLocal((prev) => ({ ...prev, [key]: undefined }));
        setFilter({ [key]: undefined });
        triggerSearch();
    };

    // build-query 에서 이 조건들이 송장 미입력만보다 앞선다
    const directIgnored =
        local.refundIssueOnly || !!local.preparation || (local.keywordType === '주문번호' && !!local.keyword?.trim());

    const onSearch = () => {
        setFilter(withoutSort(local));
        triggerSearch();
    };

    return (
        <div className="mx-3 mb-4 border border-[#ccc] border-t-2 border-t-[#2c6a9b] text-[13px] tracking-[-0.02em] text-[#333]">
            {/* 판매처 */}
            <div className="flex items-stretch border-b border-[#e3e3e3]">
                <span className="flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold">판매처</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-1.5">
                <div className="flex items-center gap-4 flex-wrap">
                    {CHANNELS.map((channel) => (
                        <label
                            key={channel.value}
                            className="flex items-center gap-1 cursor-pointer"
                        >
                            <input
                                type="checkbox"
                                className="accent-blue-600"
                                checked={
                                    channel.value
                                        ? local.channels.includes(channel.value)
                                        : local.channels.length === 0
                                }
                                onChange={() =>
                                    setLocal((prev) => ({
                                        ...prev,
                                        channels: !channel.value
                                            ? []
                                            : prev.channels.includes(channel.value)
                                                ? prev.channels.filter(
                                                        (value) => value !== channel.value
                                                    )
                                                : [...prev.channels, channel.value],
                                    }))
                                }
                            />
                            {channel.label}
                        </label>
                    ))}
                </div>
                </div>
            </div>

            {local.manualVendorId && (
                <VendorCondition vendorId={local.manualVendorId} onClear={() => clearInput('manualVendorId')} />
            )}
            {local.preparation && (
                <InputCondition label="송장 출력" onClear={() => clearInput('preparation')}>
                    <b>{preparationText(local.preparation)}의 주문만</b> (기간·구분과 상관없이 송장 출력과 같은 순서로 보입니다)
                </InputCondition>
            )}
            {local.manualInputBatchId && (
                <InputCondition label="입력 차수" onClear={() => clearInput('manualInputBatchId')}>
                    <b>한 번에 올린 엑셀 주문만</b> (기간과 상관없이 보입니다)
                </InputCondition>
            )}

            {/* 일자 */}
            <div className="flex items-stretch border-b border-[#e3e3e3]">
                <span className="flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold">일자</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-1.5">
                <select className="border rounded h-7 px-2 min-w-[100px]">
                    <option>주문일자</option>
                </select>
                <div className="flex items-center gap-2 flex-wrap">
                    {QUICK_DATE_OPTIONS.map((opt) => (
                        <label key={opt.key} className="flex items-center gap-1 cursor-pointer">
                            <input
                                type="radio"
                                name="quickDate"
                                checked={local.quickDate === opt.key}
                                onChange={() => applyQuickDate(opt)}
                                className="accent-blue-600"
                            />
                            {opt.label}
                        </label>
                    ))}
                    <div className="flex items-center gap-1 ml-2">
                        <div className="relative flex items-center">
                            <input
                                type="date"
                                className="border rounded h-7 px-2 w-36"
                                value={local.dateFrom}
                                onChange={(e) => setLocal({ ...local, dateFrom: e.target.value, quickDate: 'custom' })}
                            />
                        </div>
                        <span className="text-gray-500">~</span>
                        <div className="relative flex items-center">
                            <input
                                type="date"
                                className="border rounded h-7 px-2 w-36"
                                value={local.dateTo}
                                onChange={(e) => setLocal({ ...local, dateTo: e.target.value, quickDate: 'custom' })}
                            />
                        </div>
                    </div>
                </div>
                </div>
            </div>

            {/* 키워드 */}
            <div className="flex items-stretch border-b border-[#e3e3e3]">
                <span className="flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold">키워드</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-1.5">
                <select
                    className="border rounded h-7 px-2 min-w-[100px]"
                    value={local.keywordType}
                    onChange={(e) => setLocal({ ...local, keywordType: e.target.value as KeywordType })}
                >
                    {KEYWORD_TYPES.map((k) => (
                        <option key={k} value={k}>{k}</option>
                    ))}
                </select>
                <input
                    type="text"
                    className="border rounded h-7 px-3 flex-1 min-w-[200px]"
                    placeholder={
                        local.keywordType === '주문번호'
                            ? '20260910-3900 / 3900 / order_01J… 모두 가능'
                            : '검색어를 입력하세요'
                    }
                    value={local.keyword ?? ''}
                    onChange={(e) => setLocal({ ...local, keyword: e.target.value || undefined })}
                    onKeyDown={(e) => e.key === 'Enter' && onSearch()}
                />
                </div>
            </div>

            {/* 조건이 조용히 걸려 0건이 나오던 일을 없애려면, 무시한다는 사실을 화면이 말해야 한다. */}
            {local.keywordType === '주문번호' && (
                <div className="border-b border-[#e3e3e3] px-3 py-1.5">
                    <p className="text-xs text-gray-600">
                        주문번호 검색은 <b>기간·구분·취소제외 조건을 무시하고</b> 전체 기간에서 찾습니다.
                    </p>
                </div>
            )}

            {/* 구분 */}
            <div className="flex items-stretch border-b border-[#e3e3e3]">
                <span className="flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold">구분</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-1.5">
                <div className="flex items-center gap-4 flex-wrap">
                    {TYPE_OPTIONS.map((opt) => (
                        <Fragment key={opt.value}>
                            <label className="flex items-center gap-1 cursor-pointer">
                                <input
                                    type="radio"
                                    name="type"
                                    checked={local.type === opt.value}
                                    onChange={() =>
                                        setLocal({
                                            ...local,
                                            type: opt.value,
                                            directAwaitingInvoice: opt.value === 'direct' ? true : local.directAwaitingInvoice,
                                        })
                                    }
                                    className="accent-blue-600"
                                />
                                {opt.label}
                            </label>
                            {opt.value === 'direct' && local.type === 'direct' && (
                                <label className="-ml-1.5 flex items-center gap-1 cursor-pointer rounded-[3px] border border-[#ccc] bg-[#f9f9f9] px-2 py-0.5 font-bold">
                                    <input
                                        type="checkbox"
                                        disabled={directIgnored}
                                        checked={local.directAwaitingInvoice}
                                        onChange={(e) => setLocal({ ...local, directAwaitingInvoice: e.target.checked })}
                                        className="accent-blue-600"
                                    />
                                    송장 미입력만 <DirectAwaitingCount />
                                </label>
                            )}
                        </Fragment>
                    ))}
                </div>
                <label className="flex items-center gap-1 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={local.excludeTerminal}
                        onChange={(e) => setLocal({ ...local, excludeTerminal: e.target.checked })}
                        className="accent-blue-600"
                    />
                    취소/타임아웃 제외
                </label>
                <label className="flex items-center gap-1 cursor-pointer font-bold">
                    <input
                        type="checkbox"
                        checked={local.refundIssueOnly}
                        onChange={(e) => setLocal({ ...local, refundIssueOnly: e.target.checked, excludeTerminal: e.target.checked ? false : local.excludeTerminal, type: e.target.checked ? 'all' : local.type })}
                        className="accent-blue-600"
                    />
                    환불 결정 전·실패만
                </label>
                </div>
            </div>

            {local.type === 'direct' && local.directAwaitingInvoice && !directIgnored && (
                <div className="border-b border-[#e3e3e3] px-3 py-1.5 text-xs text-[#555]">
                    직배 주문 중 <b>아직 송장이 안 들어온 것</b>만 보여요. 기간과 상관없이 전부 보여요.
                </div>
            )}

            {/* 검색 버튼 */}
            <div className="flex justify-center py-2.5">
                <button
                    onClick={onSearch}
                    className="h-9 rounded-[3px] border border-[#245b88] bg-[#2f6ea5] px-12 text-sm font-bold text-white hover:bg-[#245b88]"
                >
                    검색
                </button>
            </div>
        </div>
    );
}

function DirectAwaitingCount() {
    const count = useQuery({
        queryKey: ['sales-orders', 'direct-awaiting-count'],
        queryFn: () =>
            orders.salesOrders.getSalesOrders({ typeGroup: 'direct', directAwaitingInvoice: true, limit: 1 }),
    });

    return <>{count.data?.total ?? ''}</>;
}

function VendorCondition({ vendorId, onClear }: { vendorId: string; onClear: () => void }) {
    const vendors = useManualOrderVendors();
    const name = vendors.data?.find((vendor) => vendor.id === vendorId)?.name;

    return (
        <InputCondition label="등록 판매처" onClear={onClear}>
            <b>{vendorId === NO_VENDOR ? '없음 (수기·사유 주문)' : (name ?? '등록 판매처 하나')}</b>
        </InputCondition>
    );
}

function InputCondition({
    label,
    onClear,
    children,
}: {
    label: string;
    onClear: () => void;
    children: ReactNode;
}) {
    return (
        <div className="flex items-stretch border-b border-[#e3e3e3]">
            <span className="flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold">{label}</span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1.5 px-3 py-1.5">
                {children}
                <button type="button" className={LIST_SMALL} aria-label={`${label} 조건 지우기`} onClick={onClear}>
                    지우기
                </button>
            </div>
        </div>
    );
}
