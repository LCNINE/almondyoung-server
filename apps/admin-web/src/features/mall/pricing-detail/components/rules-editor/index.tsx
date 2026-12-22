'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Save, Trash2, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { RuleRow } from './rule-row';
import type { ScopeTargetVariant } from './rule-scope-target';
import { DeleteRulesDialog } from '../delete-rules-dialog';
import type {
  PricingRulesResponseDto,
  PricingRuleInput,
  PricingLayer,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import type { ProductOptionGroup } from '@/lib/services/products/products-detail.types';
import {
  countVariantsWithoutBasePrice,
  hasRuleMissingScopeTarget,
  type PriceTargetVariant,
} from '../../pricing-detail-model';

function rulesFromResponse(rules: PricingRulesResponseDto): {
  base: PricingRuleInput[];
  membership: PricingRuleInput[];
} {
  const mapRule = (r: PricingRulesResponseDto['basePriceRules'][number]): PricingRuleInput => ({
    order: r.order,
    layer: r.layer,
    scopeType: r.scopeType,
    scopeTargetIds: r.scopeTargetIds ?? undefined,
    operationType: r.operationType,
    operationValue: r.operationValue,
  });
  return {
    base: rules.basePriceRules.map(mapRule),
    membership: rules.membershipPriceRules.map(mapRule),
  };
}

function makeNewRule(layer: PricingLayer, order: number): PricingRuleInput {
  return {
    order,
    layer,
    scopeType: 'all_variants',
    operationType: layer === 'base_price' ? 'override' : 'offset',
    operationValue: layer === 'base_price' ? 0 : 0,
  };
}

interface Props {
  rules: PricingRulesResponseDto | undefined;
  /** 버전 상태(draft 아님) 때문에 편집할 수 없다. */
  readonly: boolean;
  /** 저장 권한. 없으면 룰은 보기만 한다. */
  canSave: boolean;
  isSaving: boolean;
  isDeleting: boolean;
  optionGroups: ProductOptionGroup[];
  variantOptions: ScopeTargetVariant[];
  priceTargets: PriceTargetVariant[] | 'loading' | 'error';
  onSave: (dto: ReplacePricingRulesDto) => void;
  /** 넘기지 않으면 전체 삭제 버튼을 그리지 않는다(권한 없음). */
  onDelete?: () => void;
}

export function RulesEditor({
  rules,
  readonly,
  canSave,
  isSaving,
  isDeleting,
  optionGroups,
  variantOptions,
  priceTargets,
  onSave,
  onDelete,
}: Props) {
  const [base, setBase] = useState<PricingRuleInput[]>([]);
  const [membership, setMembership] = useState<PricingRuleInput[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const editable = !readonly && canSave;
  const unpricedCount =
    readonly || typeof priceTargets === 'string' ? 0 : countVariantsWithoutBasePrice(base, priceTargets);

  useEffect(() => {
    if (!rules) return;
    const parsed = rulesFromResponse(rules);
    setBase(parsed.base);
    setMembership(parsed.membership);
  }, [rules]);

  const reorder = (arr: PricingRuleInput[]): PricingRuleInput[] =>
    arr.map((r, i) => ({ ...r, order: i + 1 }));

  const makeMutators = (
    arr: PricingRuleInput[],
    set: (v: PricingRuleInput[]) => void,
    layer: PricingLayer,
  ) => ({
    onChange: (i: number, updated: PricingRuleInput) => {
      const next = [...arr];
      next[i] = updated;
      set(next);
    },
    onMoveUp: (i: number) => {
      if (i === 0) return;
      const next = [...arr];
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      set(reorder(next));
    },
    onMoveDown: (i: number) => {
      if (i === arr.length - 1) return;
      const next = [...arr];
      [next[i], next[i + 1]] = [next[i + 1], next[i]];
      set(reorder(next));
    },
    onRemove: (i: number) => {
      const next = arr.filter((_, idx) => idx !== i);
      set(reorder(next));
    },
    onAdd: () => {
      set(reorder([...arr, makeNewRule(layer, arr.length + 1)]));
    },
  });

  const bm = makeMutators(base, setBase, 'base_price');
  const mm = makeMutators(membership, setMembership, 'membership_price');

  const handleSave = () => {
    if (hasRuleMissingScopeTarget([...base, ...membership])) {
      toast.error('옵션값·옵션조합 범위의 룰은 적용 대상을 1개 이상 선택해주세요.');
      return;
    }
    // 서버에서 받은 order 를 그대로 되돌려보내면 백필 데이터의 order 중복이 그대로 나가 400 이 난다.
    // reorder 는 추가·삭제·순서이동에서만 불려서 범위/값만 고친 경우엔 중복이 남는다.
    onSave({
      basePriceRules: reorder(base),
      membershipPriceRules: reorder(membership),
    });
  };

  const renderTable = (
    arr: PricingRuleInput[],
    layer: PricingLayer,
    mutators: ReturnType<typeof makeMutators>,
  ) => (
    <div>
      {arr.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">룰이 없습니다.</p>
      ) : (
        <table className="w-full">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th className="px-3 py-2 text-center">순서</th>
              <th className="px-3 py-2 text-left">적용 범위</th>
              <th className="px-3 py-2 text-left">연산</th>
              <th className="px-3 py-2 text-left">값</th>
              <th className="px-3 py-2 text-left">작업</th>
            </tr>
          </thead>
          <tbody>
            {arr.map((rule, i) => (
              <RuleRow
                key={i}
                rule={rule}
                index={i}
                total={arr.length}
                readonly={!editable}
                optionGroups={optionGroups}
                variantOptions={variantOptions}
                onChange={mutators.onChange}
                onMoveUp={mutators.onMoveUp}
                onMoveDown={mutators.onMoveDown}
                onRemove={mutators.onRemove}
              />
            ))}
          </tbody>
        </table>
      )}
      {editable && (
        <div className="mt-2 px-3">
          <Button size="sm" variant="ghost" onClick={mutators.onAdd}>
            <Plus className="mr-1 h-3 w-3" />
            룰 추가
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-sm font-semibold">가격 룰</span>
        {!readonly && (onDelete || canSave) && (
          <div className="flex gap-2">
            {onDelete && (
              <Button
                size="sm"
                variant="outline"
                className="text-destructive hover:text-destructive"
                onClick={() => setDeleteOpen(true)}
                disabled={isDeleting || isSaving}
              >
                <Trash2 className="mr-1 h-3 w-3" />
                전체 삭제
              </Button>
            )}
            {canSave && (
              <Button size="sm" onClick={handleSave} disabled={isSaving || isDeleting}>
                <Save className="mr-1 h-3 w-3" />
                {isSaving ? '저장 중...' : '저장'}
              </Button>
            )}
          </div>
        )}
        {readonly && (
          <span className="text-xs text-muted-foreground">활성 버전은 읽기 전용입니다.</span>
        )}
      </div>

      {unpricedCount > 0 && (
        <p className="px-4 pb-3 text-sm font-semibold text-gray-700">
          판매가가 없는 옵션이 {unpricedCount}개 있어요. 저장은 되지만 판매를 시작할 수 없어요.
        </p>
      )}

      {!readonly && priceTargets === 'error' && (
        <p className="px-4 pb-3 text-sm font-semibold text-gray-700">옵션을 불러오지 못해 판매가를 확인하지 못했어요.</p>
      )}

      <div className="flex flex-col gap-6 px-4 pb-4">
        <section>
          <h3 className="mb-2 text-sm font-semibold">기준가</h3>
          {renderTable(base, 'base_price', bm)}
        </section>
        <section>
          <h3 className="mb-2 text-sm font-semibold">멤버십가</h3>
          {renderTable(membership, 'membership_price', mm)}
        </section>
      </div>

      <DeleteRulesDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={() => onDelete?.()}
        isPending={isDeleting}
      />
    </div>
  );
}
