'use client';

import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  LedgerBin,
  LedgerSpecView,
} from '@/lib/api/domains/analytics/ledger';
import type { LedgerRun } from '@/lib/services/analytics/ledger';
import { SERIES_COLORS } from '@/features/statistics/shared';
import { cn } from '@/lib/utils/ui';
import { answerModel, type AnswerModel } from '../lib/answer-model';
import { formatScalar, won } from '../lib/format';
import { gridRange, periodTitle, periodsBetween } from '../lib/periods';

type ModelOf<K extends AnswerModel['kind']> = Extract<AnswerModel, { kind: K }>;

/** 앞의 두 값이 답이고 나머지는 그 답의 분모 같은 곁값이다. */
function NumberAnswer({ items }: ModelOf<'number'>) {
  return (
    <dl className="flex flex-wrap items-end gap-x-12 gap-y-4">
      {items.map((item, i) => (
        <div key={item.label}>
          <dt className="text-sm text-gray-500">{item.label}</dt>
          <dd
            className={cn(
              'tabular-nums text-gray-900',
              i < 2 ? 'text-4xl font-bold' : 'text-xl font-medium'
            )}
          >
            {item.text}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function BarsAnswer({
  groups,
  headers,
  selected,
  onSelect,
}: {
  groups: ModelOf<'bars'>['groups'];
  headers: string[];
  selected: LedgerBin | null;
  onSelect: (bin: LedgerBin | null) => void;
}) {
  if (groups.length === 0)
    return <p className="text-sm text-gray-500">조건에 맞는 고객이 없습니다</p>;
  return (
    <div className="space-y-1 text-sm">
      <div className="flex items-center gap-3 px-2 text-gray-500">
        <span className="w-44 shrink-0" />
        <span className="flex-1" />
        {headers.map((header) => (
          <span key={header} className="w-28 shrink-0 text-right">
            {header}
          </span>
        ))}
      </div>
      {groups.map((group) => {
        const active = group.bin === selected;
        return (
          <button
            key={group.bin}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(active ? null : group.bin)}
            className={cn(
              'flex w-full cursor-pointer items-center gap-3 rounded border px-2 py-1 text-left hover:bg-gray-50',
              active ? 'border-orange-500' : 'border-transparent'
            )}
          >
            <span className="w-44 shrink-0 truncate" title={group.label}>
              {group.label}
            </span>
            <span className="h-5 flex-1 rounded bg-gray-100">
              <span
                className="block h-5 rounded"
                style={{
                  width: `${group.ratio * 100}%`,
                  backgroundColor: SERIES_COLORS[0],
                }}
              />
            </span>
            {group.texts.map((text, i) => (
              <span
                key={headers[i]}
                className="w-28 shrink-0 text-right tabular-nums text-gray-900"
              >
                {text}
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
}

function TrendAnswer({
  run,
  points,
  valueLabel,
  money,
}: {
  run: LedgerRun;
  points: ModelOf<'trend'>['points'];
  valueLabel: string;
  money: boolean;
}) {
  const { result, zoom } = run;
  const data = useMemo(() => {
    const range = gridRange({ ...result, cells: [] });
    if (!range) return [];
    const values = new Map(points.map((point) => [point.key, point.value]));
    return periodsBetween(range.first, range.last, zoom).map((period) => ({
      ...period,
      value: values.get(period.key) ?? 0,
    }));
  }, [result, zoom, points]);
  if (data.length === 0)
    return <p className="text-sm text-gray-500">조건에 맞는 고객이 없습니다</p>;
  const names = new Map(
    data.map((period) => [
      period.key,
      zoom === 'y' || !period.startsYear ? period.label : String(period.year),
    ])
  );
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="#e5e7eb" />
          <XAxis
            dataKey="key"
            tickFormatter={(key: string) => names.get(key) ?? key}
            tick={{ fontSize: 12 }}
            tickLine={false}
          />
          <YAxis
            tickFormatter={(value: number) =>
              money ? won(value) : value.toLocaleString('ko-KR')
            }
            tick={{ fontSize: 12 }}
            width={64}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            cursor={{ fill: '#f3f4f6' }}
            labelFormatter={(key: string) => periodTitle(key, zoom)}
            formatter={(value: number) => [
              formatScalar(value, { money }),
              valueLabel,
            ]}
          />
          <Bar
            dataKey="value"
            fill={SERIES_COLORS[0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function Answer({
  spec,
  run,
  selectedBin,
  onSelectBin,
}: {
  spec: LedgerSpecView;
  run: LedgerRun;
  selectedBin: LedgerBin | null;
  onSelectBin: (bin: LedgerBin | null) => void;
}) {
  const { result } = run;
  const model = useMemo(() => answerModel(spec, result), [spec, result]);
  switch (model.kind) {
    case 'number':
      return <NumberAnswer {...model} />;
    case 'bars':
      return (
        <BarsAnswer
          groups={model.groups}
          headers={result.measures.map((measure) => measure.label)}
          selected={selectedBin}
          onSelect={onSelectBin}
        />
      );
    case 'trend':
      return (
        <TrendAnswer
          run={run}
          points={model.points}
          valueLabel={model.valueLabel}
          money={(spec.trend?.value ?? 'amount') === 'amount'}
        />
      );
    case 'grid':
      return (
        <p className="text-2xl font-bold tabular-nums text-gray-900">
          조건에 맞는 고객 {model.total.toLocaleString('ko-KR')}명
        </p>
      );
  }
}
