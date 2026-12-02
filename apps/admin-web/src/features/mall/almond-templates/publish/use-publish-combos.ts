'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { usePrintOptions, usePrintQuotes } from '@/lib/services/products';
import type { AdminAlmondTemplateDto } from '@/lib/types/dto/products';
import type {
  PrintComboDto,
  PrintKind,
  PublishPrintComboDto,
} from '@/lib/types/dto/print-catalog';
import {
  COMBO_LIMIT,
  accessoryLabels,
  accessoryPrice,
  baseKey,
  blockers,
  combos,
  defaultAwk,
  gridSize,
  memberPriceFor,
  parseTemplateSize,
  qtyAllowed,
  qtyChoices,
  qtyLabel,
  quoteBatches,
  quoteId,
  quoteSignature,
  sidesFor,
  withAccessories,
  type ComboLabels,
  type DiscountPct,
  type PickedAxes,
} from './publish-model';
import type { AxisName, OptionRow } from './step-options';

export interface ComboInput {
  picked: PickedAxes;
  off: string[];
  edited: Record<string, number>;
  discountPct: DiscountPct;
}

export type ComboRow = OptionRow & { combo: PublishPrintComboDto };

// 게시 창과 게시 페이지가 같이 쓰는 옵션·견적·가격 계산. 판매가를 정하는 방법만 basePrice 로 받는다
export function usePublishCombos({
  template,
  kind,
  input,
  quoting,
  basePrice,
  onInitialPick,
}: {
  template: AdminAlmondTemplateDto;
  kind: PrintKind;
  input: ComboInput;
  // false 면 견적을 부르지 않는다(옵션 단계 전이거나 상품을 이미 만든 경우)
  quoting: boolean;
  // 부자재 없는 기본 조합의 판매가
  basePrice: (cost: number, combo: PrintComboDto) => number;
  // 처음 옵션을 받으면 고를 기본 축. 이미 고른 게 있으면 무시한다
  onInitialPick: (picked: PickedAxes) => void;
}) {
  const [costs, setCosts] = useState<Record<string, number | null>>({});
  const [retryTick, setRetryTick] = useState(0);
  const requested = useRef(new Set<string>());

  const { width, height } = parseTemplateSize(template.size);
  const optionsQuery = usePrintOptions(kind, width, height);
  const loaded = optionsQuery.data;
  const options = useMemo(
    () =>
      loaded
        ? {
            ...loaded,
            colors: sidesFor(loaded.colors, template.printsBack ?? true),
          }
        : undefined,
    [loaded, template.printsBack]
  );
  const quotes = usePrintQuotes();
  const { picked, off: offList, edited, discountPct } = input;

  // 처음 옵션을 받으면 첫 용지·모든 면·첫 수량을 골라 둔다
  useEffect(() => {
    if (!options) return;

    const firstQty = qtyChoices(options.quantities)[0];
    onInitialPick({
      papers: options.papers.slice(0, 1).map((p) => p.paperno),
      colors: options.colors.map((c) => c.colorno),
      qtys: firstQty === undefined ? [] : [firstQty],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  const awk = useMemo(
    () =>
      options ? defaultAwk(options.requiredAwk, options.forbiddenAwk) : [],
    [options]
  );

  // 임시 저장한 선택 중 지금 와우프레스에 없는 값은 버린다
  const list = useMemo(() => {
    if (!options) return [];

    const papers = new Set(options.papers.map((p) => p.paperno));
    const colors = new Set(options.colors.map((c) => c.colorno));
    const current = {
      papers: picked.papers.filter((v) => papers.has(v)),
      colors: picked.colors.filter((v) => colors.has(v)),
      qtys: picked.qtys,
    };

    return withAccessories(
      combos(current, awk, (p, c, q) =>
        qtyAllowed(options.quantities, p, c, q)
      ),
      options.accessoryAxes
    );
  }, [options, picked, awk]);
  const accessoryAxes = useMemo(() => options?.accessoryAxes ?? [], [options]);
  const size = useMemo(() => ({ width, height }), [width, height]);
  const signature = quoteSignature(list, offList, size);

  // 판매할 조합 중 아직 부르지 않은 것만 견적한다
  useEffect(() => {
    if (!quoting) return;

    for (const batch of quoteBatches(list, offList, size, requested.current)) {
      // 응답은 보낸 입력의 견적 id 로 저장해, 그 사이 후가공이 바뀌면 지금 행이 옛 견적을 읽지 않게 한다
      const sentIds = new Map(batch.map((c) => [c.key, quoteId(c, size)]));
      for (const id of sentIds.values()) requested.current.add(id);
      quotes
        .mutateAsync({ kind, body: { width, height, combos: batch } })
        .then((result) =>
          setCosts((prev) => {
            const next = { ...prev };
            for (const r of result) {
              const id = sentIds.get(r.key);
              if (id) next[id] = r.verdict.ok ? r.verdict.supply : null;
            }

            return next;
          })
        )
        .catch(() =>
          setCosts((prev) => ({
            ...prev,
            ...Object.fromEntries(
              [...sentIds.values()].map((id) => [id, null])
            ),
          }))
        );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoting, signature, retryTick]);

  const paperLabel = new Map(options?.papers.map((p) => [p.paperno, p.label]));
  const colorLabel = new Map(options?.colors.map((c) => [c.colorno, c.label]));
  const off = new Set(offList);
  const labelsOf = (c: PrintComboDto): ComboLabels => ({
    paper: paperLabel.get(c.paperno) ?? String(c.paperno),
    side: colorLabel.get(c.colorno) ?? String(c.colorno),
    qty: qtyLabel(kind, c.qty),
    ...(accessoryAxes.length > 0
      ? { extras: accessoryLabels(c, accessoryAxes) }
      : {}),
  });

  // 판매가 방법은 배너(부자재 없는 기본 조합)에만 적용하고, 부자재는 정해 둔 판매가를 더한다
  const basePrices: Record<string, number> = { ...edited };
  for (const c of list) {
    const cost = costs[quoteId(c, size)];
    if (!c.accessories && typeof cost === 'number' && !(c.key in edited))
      basePrices[c.key] = basePrice(cost, c);
  }

  const rows: ComboRow[] = list.map((c) => {
    const addon = accessoryPrice(c, accessoryAxes);
    const base = basePrices[baseKey(c.key)];
    const price = edited[c.key] ?? (base === undefined ? 0 : base + addon);
    const memberPrice = discountPct
      ? c.key in edited || base === undefined
        ? memberPriceFor(price, discountPct)
        : memberPriceFor(base, discountPct) + addon
      : null;
    const optionLabels = labelsOf(c);
    const extraText = optionLabels.extras
      ?.map((e) => `${e.group} ${e.value}`)
      .join(' · ');

    return {
      key: c.key,
      label: [
        optionLabels.paper,
        optionLabels.side,
        optionLabels.qty,
        extraText,
      ]
        .filter(Boolean)
        .join(' · '),
      cost: quoteId(c, size) in costs ? costs[quoteId(c, size)] : undefined,
      price,
      memberPrice,
      on: !off.has(c.key),
      edited: c.key in edited,
      combo: { ...c, price, memberPrice, optionLabels },
    };
  });

  const problems = blockers(
    rows.map((r) => ({
      key: r.key,
      cost: r.cost ?? null,
      price: r.price,
      memberPrice: r.memberPrice,
      on: r.on,
      labels: r.combo.optionLabels,
    })),
    options?.bleedMatches ?? false
  );
  const pending = rows.filter((r) => r.on && r.cost === undefined).length;
  const selling = rows.flatMap((r) =>
    r.on && typeof r.cost === 'number' ? [{ price: r.price, cost: r.cost }] : []
  );

  // 고른 축을 바꾼 결과. 바꿀 수 없으면 null
  const toggleAxis = (axis: AxisName, value: number): PickedAxes | null => {
    const current = picked[axis];
    if (current.includes(value)) {
      return current.length > 1
        ? { ...picked, [axis]: current.filter((v) => v !== value) }
        : null;
    }

    const next = {
      ...picked,
      [axis]: [...current, value].sort((a, b) => a - b),
    };
    const nextLabels = options
      ? withAccessories(
          combos(next, awk, (p, c, q) =>
            qtyAllowed(options.quantities, p, c, q)
          ),
          accessoryAxes
        )
          .filter((c) => !off.has(c.key))
          .map((c) => labelsOf(c))
      : [];
    if (gridSize(nextLabels) > COMBO_LIMIT) {
      toast.error(`조합은 ${COMBO_LIMIT}개까지 만들 수 있어요.`);

      return null;
    }

    return next;
  };

  const retryFailed = () => {
    const failed = Object.keys(costs).filter((key) => costs[key] === null);
    for (const key of failed) requested.current.delete(key);
    setCosts((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([, v]) => v !== null))
    );
    setRetryTick((n) => n + 1);
  };

  const axes = options
    ? {
        papers: options.papers.map((p) => ({
          value: p.paperno,
          label: p.label,
        })),
        colors: options.colors.map((c) => ({
          value: c.colorno,
          label: c.label,
        })),
        qtys: qtyChoices(options.quantities).map((q) => ({
          value: q,
          label: qtyLabel(kind, q),
        })),
      }
    : null;
  const awkLabels = options
    ? options.requiredAwk.flatMap((g) =>
        g.options
          .filter((o) => awk.includes(o.jobno))
          .map((o) => `${g.group} ${o.label}`)
      )
    : [];

  return {
    width,
    height,
    size,
    optionsQuery,
    options,
    awk,
    labelsOf,
    rows,
    problems,
    pending,
    selling,
    axes,
    awkLabels,
    toggleAxis,
    retryFailed,
  };
}
