/** @format */

'use client';

import React, { useState, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils/cn';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { TableColumn } from './data-table';

/**
 * MergedDataTable — 칸선이 있는 표에 rowspan 지원을 더한 공통 컴포넌트
 *
 * - `groupKey`로 연속된 행을 그룹화하여 `merged: true` 컬럼에 rowspan을 적용합니다.
 * - `mergeCheckbox: true`이면 체크박스도 그룹당 1개로 병합됩니다.
 *   이 경우 selectedRowKeys는 groupKey 값(그룹 식별자)을 담습니다.
 * - `mergeCheckbox`가 false/미설정이면 행별 체크박스가 렌더링됩니다.
 *   이 경우 selectedRowKeys는 rowKey 값을 담습니다.
 */
export interface MergedTableColumn<T = unknown> extends TableColumn<T> {
    /** true이면 같은 그룹의 첫 번째 행만 셀을 렌더링하고 rowspan으로 병합합니다. */
    merged?: boolean;
}

type BaseProps<T> = {
    data: T[];
    columns: MergedTableColumn<T>[];
    /** 행을 고유하게 식별하는 키 또는 함수 */
    rowKey: keyof T | ((row: T, index: number) => string);
    /** 연속된 행 중 같은 값을 반환하는 행들을 하나의 그룹으로 묶습니다 */
    groupKey: keyof T | ((row: T) => string);
    className?: string;
    loading?: boolean;
    /** 데이터 갱신 중 여부 (loading과 동일하게 스켈레톤 표시) */
    isFetching?: boolean;
    emptyMessage?: string;
    getRowClassName?: (row: T, globalIndex: number) => string;
    /** 행 클릭 시 이동할 URL (DataTable과 동일) */
    navigateTo?: (row: T) => string;
    /** 행의 빈 곳을 누르면 부른다. 셀 안 버튼·링크·입력이나 셀에서 띄운 대화상자 클릭, 글자 선택은 행 클릭으로 치지 않는다 */
    onRowClick?: (row: T) => void;
    /** 긴 목록 스크롤 시 헤더를 상단에 고정 (opt-in) */
    stickyHeader?: boolean;
};

type WithSelection<T> = BaseProps<T> & {
    selectable: true;
    /**
     * true이면 체크박스가 그룹당 1개로 병합됩니다.
     * selectedRowKeys에는 groupKey 값(그룹 식별자)이 들어갑니다.
     */
    mergeCheckbox?: boolean;
    selectedRowKeys: Set<string>;
    onSelectedRowKeysChange: (keys: Set<string>) => void;
    /**
     * 행(또는 그룹의 첫 번째 행)이 선택 가능한지 여부.
     * false를 반환하면 체크박스가 비활성화됩니다.
     */
    isRowSelectable?: (row: T) => boolean;
    unselectableLabel?: (row: T) => string | undefined;
    /** 체크박스를 읽을 때 쓸 줄 이름. 넘기면 이름 선택, 못 고르는 까닭으로 읽힌다 */
    rowLabel?: (row: T) => string;
    selectedRowClassName?: string;
    /** 체크박스 아래에 그릴 것(행 번호 등) */
    renderUnderCheckbox?: (row: T) => React.ReactNode;
    selectAllDisabled?: boolean;
};

type WithoutSelection<T> = BaseProps<T> & {
    selectable?: false;
    mergeCheckbox?: never;
    selectedRowKeys?: never;
    onSelectedRowKeysChange?: never;
    isRowSelectable?: never;
    unselectableLabel?: never;
    rowLabel?: never;
    selectedRowClassName?: never;
    renderUnderCheckbox?: never;
    selectAllDisabled?: never;
};

export type MergedDataTableProps<T> = WithSelection<T> | WithoutSelection<T>;

export const HEAD_CELL =
    'h-[52px] border-t-2 border-b-2 border-r border-t-[#066d9b] border-b-[#b2b2b2] border-r-[#cecece] border-l-[#cecece] bg-[#f8f8f8] px-1 text-center font-bold';
export const BODY_CELL =
    'border-b border-r border-[#cecece] px-1.5 py-[7px] align-middle break-keep [overflow-wrap:anywhere]';
const STICKY_HEAD = 'min-[1441px]:sticky min-[1441px]:top-[58px] min-[1441px]:z-20';

const ROW_CLICK_IGNORED =
    'button, a, input, select, textarea, label, [role^="menu"], [role="dialog"], [role="alertdialog"]';

export function isRowClickIgnored(e: React.MouseEvent<HTMLElement>): boolean {
    const target = e.target;
    if (!(target instanceof Element)) return true;
    // 셀에서 띄운 대화상자는 포털이라 DOM 은 밖인데 React 이벤트는 행까지 올라온다
    if (!e.currentTarget.contains(target)) return true;
    if (target.closest(ROW_CLICK_IGNORED)) return true;

    return Boolean(window.getSelection()?.toString());
}

function checkboxLabel(name: string | undefined, blocked: string | undefined): string {
    if (!name) return blocked || '행 선택';

    return blocked ? `${name} 선택, ${blocked}` : `${name} 선택`;
}

type RowMeta<T> = {
    row: T;
    rowId: string;
    groupId: string;
    /** > 0이면 그룹의 첫 행(rowspan 값), 0이면 병합 대상(merged 셀 렌더 스킵) */
    span: number;
    globalIndex: number;
};

export function MergedDataTable<T extends Record<string, unknown>>(
    props: MergedDataTableProps<T>,
) {
    const router = useRouter();
    
    const {
        data,
        columns,
        rowKey,
        groupKey,
        className,
        loading = false,
        isFetching = false,
        emptyMessage = '데이터가 없습니다.',
        getRowClassName,
        navigateTo,
        onRowClick,
        stickyHeader = false,
    } = props;

    const {
        selectable,
        mergeCheckbox,
        selectedRowKeys,
        onSelectedRowKeysChange,
        isRowSelectable,
        unselectableLabel,
        rowLabel,
        selectedRowClassName = 'bg-[#d6e8fb]',
        renderUnderCheckbox,
        selectAllDisabled = false,
    } = props as WithSelection<T>;

    const [sortConfig, setSortConfig] = useState<{
        key: string;
        direction: 'asc' | 'desc';
    } | null>(null);

    const getRowId = useCallback(
        (row: T, index: number): string => {
            if (typeof rowKey === 'function') return rowKey(row, index);
            return String(row[rowKey as keyof T]);
        },
        [rowKey],
    );

    const getGroupId = useCallback(
        (row: T): string => {
            if (typeof groupKey === 'function') return groupKey(row);
            return String(row[groupKey as keyof T]);
        },
        [groupKey],
    );

    /* ── 정렬 ─────────────────────────────────────────── */
    const sortedData = useMemo(() => {
        if (!sortConfig) return data;
        return [...data].sort((a, b) => {
            const aVal = a[sortConfig.key];
            const bVal = b[sortConfig.key];
            const dir = sortConfig.direction === 'asc' ? 1 : -1;
            if (typeof aVal === 'number' && typeof bVal === 'number')
                return (aVal - bVal) * dir;
            if (typeof aVal === 'string' && typeof bVal === 'string')
                return aVal.localeCompare(bVal) * dir;
            return 0;
        });
    }, [data, sortConfig]);

    /* ── 그룹 메타 계산 ────────────────────────────────── */
    const rows: RowMeta<T>[] = useMemo(() => {
        const result: RowMeta<T>[] = sortedData.map((row, idx) => ({
            row,
            rowId: getRowId(row, idx),
            groupId: getGroupId(row),
            span: 1,
            globalIndex: idx,
        }));

        for (let i = 0; i < result.length; i++) {
            if (result[i].span === 0) continue;
            let span = 1;
            while (
                i + span < result.length &&
                result[i + span].groupId === result[i].groupId
            ) {
                result[i + span].span = 0;
                span++;
            }
            result[i].span = span;
        }
        return result;
    }, [sortedData, getRowId, getGroupId]);

    const boxes = useMemo(() => {
        const result: RowMeta<T>[][] = [];

        for (const meta of rows) {
            if (meta.span > 0) {
                result.push([meta]);
            } else {
                result[result.length - 1].push(meta);
            }
        }

        return result;
    }, [rows]);

    /* ── 선택 로직 ─────────────────────────────────────── */
    const allSelectableKeys = useMemo<Set<string>>(() => {
        if (!selectable) return new Set();
        if (mergeCheckbox) {
            const firstRows = new Map<string, T>();
            for (const { row, groupId } of rows) {
                if (!firstRows.has(groupId)) firstRows.set(groupId, row);
            }
            const result = new Set<string>();
            firstRows.forEach((row, groupId) => {
                if (!isRowSelectable || isRowSelectable(row)) result.add(groupId);
            });
            return result;
        }
        const result = new Set<string>();
        rows.forEach(({ row, rowId }) => {
            if (!isRowSelectable || isRowSelectable(row)) result.add(rowId);
        });
        return result;
    }, [selectable, mergeCheckbox, rows, isRowSelectable]);

    const isAllSelected =
        selectable &&
        allSelectableKeys.size > 0 &&
        [...allSelectableKeys].every((k) => selectedRowKeys?.has(k));

    const isIndeterminate =
        selectable && !!selectedRowKeys && selectedRowKeys.size > 0 && !isAllSelected;

    const handleSelectAll = (checked: boolean) => {
        if (!selectable) return;
        onSelectedRowKeysChange(checked ? new Set(allSelectableKeys) : new Set());
    };

    const handleToggleRow = (groupId: string, rowId: string, canSelect: boolean) => {
        if (!selectable || !canSelect) return;
        const key = mergeCheckbox ? groupId : rowId;
        const next = new Set(selectedRowKeys ?? []);
        next.has(key) ? next.delete(key) : next.add(key);
        onSelectedRowKeysChange(next);
    };

    const handleSort = (key: string) => {
        setSortConfig((prev) =>
            prev?.key === key && prev.direction === 'asc'
                ? { key, direction: 'desc' }
                : { key, direction: 'asc' },
        );
    };

    /* ── 렌더 ──────────────────────────────────────────── */
    return (
        <div className={cn('max-[1440px]:overflow-x-auto', className)}>
            <table className="w-full min-w-[1200px] table-fixed border-separate border-spacing-0 text-[13px] leading-[1.45] tracking-[-0.02em] text-[#333]">
                <thead>
                    <tr>
                        {selectable && (
                            <th className={cn(HEAD_CELL, 'w-[38px] border-l', stickyHeader && STICKY_HEAD)}>
                                <div className="flex justify-center items-center">
                                    <Checkbox
                                        className="w-4 h-4 border-[#8a8a8a] bg-white"
                                        checked={
                                            isAllSelected ? true
                                            : isIndeterminate ? 'indeterminate'
                                            : false
                                        }
                                        onCheckedChange={(v) => handleSelectAll(!!v)}
                                        disabled={selectAllDisabled}
                                        aria-label="모두 선택"
                                    />
                                </div>
                            </th>
                        )}
                        {columns.map((col) => (
                            <th
                                key={col.key}
                                className={cn(
                                    HEAD_CELL,
                                    col.sortable && 'cursor-pointer',
                                    !selectable && 'first:border-l',
                                    stickyHeader && STICKY_HEAD,
                                )}
                                style={col.width ? { width: col.width } : undefined}
                                onClick={() => col.sortable && handleSort(col.key)}
                            >
                                <div className="flex items-center justify-center gap-1 whitespace-pre-line">
                                    {col.label}
                                    {col.sortable && sortConfig?.key === col.key &&
                                        (sortConfig.direction === 'asc'
                                            ? <ArrowUp size={12} />
                                            : <ArrowDown size={12} />)}
                                </div>
                            </th>
                        ))}
                    </tr>
                </thead>
                    {loading || isFetching ? (
                        <tbody>{
                        Array.from({ length: 10 }).map((_, i) => (
                            <tr key={`skeleton-${i}`}>
                                {selectable && (
                                    <td>
                                        <Skeleton className="h-4 w-4 mx-auto" />
                                    </td>
                                )}
                                {columns.map((col) => (
                                    <td key={col.key}>
                                        <Skeleton className="h-4 w-full" />
                                    </td>
                                ))}
                            </tr>
                        ))
                        }</tbody>
                    ) : rows.length === 0 ? (
                        <tbody><tr>
                            <td
                                colSpan={columns.length + (selectable ? 1 : 0)}
                                className="py-8 text-center text-muted-foreground"
                            >
                                {emptyMessage}
                            </td>
                        </tr></tbody>
                    ) : (
                        // 묶음마다 tbody 하나 — 가리킨 줄과 그 묶음의 합친 칸을 함께 강조한다
                        boxes.map((box) => (
                        <tbody key={box[0].rowId} className="group/box">
                        {box.map(({ row, rowId, groupId, span, globalIndex }) => {
                            const isFirst = span > 0;
                            const selKey = mergeCheckbox ? groupId : rowId;
                            const isSelected =
                                selectable && (selectedRowKeys?.has(selKey) ?? false);
                            const canSelect =
                                !isRowSelectable || isRowSelectable(row);
                            const rowClass = getRowClassName?.(row, globalIndex) ?? '';
                            const href = navigateTo ? navigateTo(row) : undefined;

                            return (
                                <tr
                                    key={rowId}
                                    className={cn(
                                        'bg-white',
                                        rowClass,
                                        'hover:bg-[#ffeeee]!',
                                        (href || onRowClick) && 'cursor-pointer',
                                    )}
                                    onClick={(e) => {
                                        if (href) return router.push(href);
                                        if (!onRowClick) return;
                                        if (isRowClickIgnored(e)) return;
                                        onRowClick(row);
                                    }}
                                >
                                    {/* 체크박스 셀: mergeCheckbox=true이면 첫 행만(rowspan), 아니면 매 행 */}
                                    {selectable && (mergeCheckbox ? isFirst : true) && (
                                        <td
                                            rowSpan={mergeCheckbox ? span : 1}
                                            className={cn(BODY_CELL, 'border-l text-center', isSelected && selectedRowClassName)}
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <div className="flex justify-center items-center">
                                                <Checkbox
                                                    className="w-4 h-4 border-[#8a8a8a] bg-white"
                                                    checked={isSelected}
                                                    disabled={!canSelect}
                                                    onCheckedChange={() =>
                                                        handleToggleRow(groupId, rowId, canSelect)
                                                    }
                                                    aria-label={
                                                        checkboxLabel(
                                                            rowLabel?.(row),
                                                            canSelect ? undefined : unselectableLabel?.(row),
                                                        )
                                                    }
                                                />
                                            </div>
                                            {renderUnderCheckbox?.(row)}
                                        </td>
                                    )}

                                    {/* 데이터 셀 */}
                                    {columns.map((col) => {
                                        // merged 컬럼은 첫 행만 렌더링 (이후 행은 skip → rowspan으로 커버)
                                        if (col.merged && !isFirst) return null;

                                        const value = row[col.key as keyof T];
                                        const alignClass =
                                            col.align === 'right' ? 'text-right'
                                            : col.align === 'left' ? 'text-left'
                                            : 'text-center';

                                        return (
                                            <td
                                                key={col.key}
                                                rowSpan={col.merged ? span : 1}
                                                className={cn(
                                                    BODY_CELL,
                                                    col.merged && 'group-hover/box:bg-[#ffeeee]',
                                                    !selectable && 'first:border-l',
                                                    alignClass,
                                                )}
                                            >
                                                {col.render
                                                    ? col.render(value as unknown, row as unknown as T, globalIndex)
                                                    : (value as React.ReactNode)}
                                            </td>
                                        );
                                    })}
                                </tr>
                            );
                        })}
                        </tbody>
                        ))
                    )}
            </table>
        </div>
    );
}

/** MergedDataTable에서 그룹 기반 선택 상태를 관리하는 헬퍼 훅 */
export function useMergedTableSelection<T extends Record<string, unknown>>(
    data: T[],
    groupKey: keyof T | ((row: T) => string),
) {
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

    const getGroupId = useCallback(
        (row: T): string => {
            if (typeof groupKey === 'function') return groupKey(row);
            return String(row[groupKey as keyof T]);
        },
        [groupKey],
    );

    const selectedRows = useMemo(
        () => data.filter((row) => selectedKeys.has(getGroupId(row))),
        [data, selectedKeys, getGroupId],
    );

    const clearSelection = () => setSelectedKeys(new Set());

    return {
        selectionProps: {
            selectedRowKeys: selectedKeys,
            onSelectedRowKeysChange: setSelectedKeys,
        },
        selectedKeys,
        selectedRows,
        clearSelection,
    };
}
