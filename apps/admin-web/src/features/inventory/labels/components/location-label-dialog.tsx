'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  useLocationLabelImages,
  useLocationRacks,
} from '@/lib/services/inventory';
import { LabelActions, LabelResultView, useLabelResult } from './label-result';

export interface LocationLabelTarget {
  id: string;
  code: string;
}

/** 랙 표시 — `{열}-{랙 두 자리}` (예: A-07). 물류앱 라벨 화면과 같다. */
function rackText(columnName: string, rackNumber: number): string {
  return `${columnName}-${String(rackNumber).padStart(2, '0')}`;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
} & (
  | { mode: 'selected'; locations: LocationLabelTarget[] }
  | { mode: 'rack'; warehouseId: string }
);

/**
 * 로케이션(선반 칸) 라벨을 웹에서 찍는다(#1539). 칸마다 1장, 코드 순서(core 가 정한다) — 물류앱과 같다.
 * 고른 칸만(selected) 또는 랙 하나의 칸 전부(rack).
 */
export function LocationLabelDialog(props: Props) {
  const { open, onOpenChange, onCloseAutoFocus } = props;
  const [rows, setRows] = useState<LocationLabelTarget[]>([]);
  const [rackId, setRackId] = useState('');
  const make = useLocationLabelImages();
  const result = useLabelResult();
  const racks = useLocationRacks(
    props.mode === 'rack' ? props.warehouseId : '',
    undefined,
    true
  );

  useEffect(() => {
    if (!open) return;
    setRows(props.mode === 'selected' ? props.locations : []);
    setRackId('');
    result.reset();
    // 열 때 한 번만 — 열린 동안 표가 다시 그려져도 뺀 칸을 되살리지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rackOptions = useMemo(
    () =>
      [...(racks.data ?? [])]
        .sort(
          (a, b) =>
            a.column.columnName.localeCompare(b.column.columnName) ||
            a.rackNumber - b.rackNumber
        )
        .map((r) => ({
          value: r.id,
          label: rackText(r.column.columnName, r.rackNumber),
        })),
    [racks.data]
  );

  const problem =
    props.mode === 'rack'
      ? rackProblem()
      : rows.length === 0
        ? '찍을 칸이 없어요'
        : null;

  // 목록을 다시 못 불러왔거나 고른 랙이 새 목록에 없으면, 전에 고른 랙으로 찍지 않는다.
  function rackProblem(): string | null {
    if (racks.isError) return '랙 목록을 다시 불러온 뒤 고르세요';
    if (!rackId) return '랙을 골라 주세요';
    if (!rackOptions.some((o) => o.value === rackId))
      return '고른 랙이 목록에 없어요. 다시 골라 주세요';

    return null;
  }

  // 오류·목록에서 사라짐은 남은 미리보기를 버린다 — 다시 고르고 새로 미리보기를 만든 뒤에만 찍는다.
  // 다시 조회하는 동안(isFetching — 다시 열 때·재연결·자동 재시도)은 잠깐 막기만 하고, 끝나면 남은 미리보기를 그대로 쓴다.
  const rackInvalid =
    props.mode === 'rack' &&
    (racks.isError ||
      (!!rackId && !rackOptions.some((o) => o.value === rackId)));
  const rackBusy = props.mode === 'rack' && racks.isFetching;

  useEffect(() => {
    if (rackInvalid) result.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rackInvalid]);

  const remove = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
    result.reset();
  };
  const pickRack = (id: string) => {
    setRackId(id);
    result.reset();
  };
  const preview = () => {
    if (problem) return;
    void result.load(() =>
      make.mutateAsync(
        props.mode === 'rack'
          ? { rackId }
          : { locationIds: rows.map((r) => r.id) }
      )
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>
            {props.mode === 'rack' ? '랙 라벨 출력' : '로케이션 라벨 출력'}
          </DialogTitle>
          <DialogDescription>
            {props.mode === 'rack'
              ? '고른 랙의 활성 칸 라벨을 코드 순서로 1장씩 찍습니다. 새 랙을 설치할 때 씁니다.'
              : '고른 칸의 라벨을 코드 순서(서버가 정함)로 1장씩 찍습니다.'}{' '}
            미리보기로 라벨을 확인한 뒤 인쇄 창에서 라벨 프린터를 고르세요.
          </DialogDescription>
        </DialogHeader>

        {props.mode === 'rack' ? (
          <div className="max-w-xs space-y-1">
            <label id="rack-label-select" className="text-sm font-medium">
              랙
            </label>
            <Select
              value={rackId}
              onValueChange={pickRack}
              disabled={
                racks.isError || racks.isLoading || rackOptions.length === 0
              }
            >
              <SelectTrigger aria-labelledby="rack-label-select">
                <SelectValue
                  placeholder={racks.isLoading ? '랙 불러오는 중…' : '랙 선택'}
                />
              </SelectTrigger>
              <SelectContent>
                {rackOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {racks.isError ? (
              <div
                role="alert"
                className="flex items-center gap-2 text-sm text-destructive"
              >
                <span>랙 목록을 불러오지 못했어요.</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void racks.refetch()}
                >
                  다시 불러오기
                </Button>
              </div>
            ) : racks.isSuccess && rackOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                이 창고에는 활성 랙이 없어요. 열·랙을 먼저 만든 뒤 찍으세요.
              </p>
            ) : null}
          </div>
        ) : (
          <ul className="min-w-0 divide-y rounded-md border">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2 px-3 py-2">
                <span className="flex-1 font-mono text-sm">{r.code}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => remove(r.id)}
                >
                  빼기
                </Button>
              </li>
            ))}
          </ul>
        )}

        <p className="text-sm">
          {result.preview ? (
            <>
              칸{' '}
              <strong>
                {result.preview.labels + result.preview.skipped.length}
              </strong>
              개 · 찍을 라벨 <strong>{result.preview.labels}</strong>장
            </>
          ) : props.mode === 'selected' ? (
            <>
              총 <strong>{rows.length}</strong>장
            </>
          ) : (
            '미리보기에서 칸 수와 장수를 확인하세요'
          )}
          {problem ? (
            <span className="ml-2 text-destructive">{problem}</span>
          ) : null}
        </p>

        <LabelResultView
          result={result}
          context="location"
          nameOf={(ref, code) =>
            code ?? rows.find((r) => r.id === ref)?.code ?? ref
          }
        />

        <DialogFooter>
          <LabelActions
            result={result}
            onClose={() => onOpenChange(false)}
            onPreview={preview}
            previewDisabled={!!problem || rackBusy}
            previewPending={make.isPending}
            printDisabled={!!problem || rackBusy}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
