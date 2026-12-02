'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { ShippingGroup } from '@/lib/api/domains/medusa/shipping-groups';
import type { PrintOptionsDto } from '@/lib/types/dto/print-catalog';

interface StepInfoProps {
  name: string;
  onNameChange: (name: string) => void;
  kindLabel: string;
  width: number;
  height: number;
  options: PrintOptionsDto | undefined;
  shippingGroupCode: string;
  onShippingGroupChange: (code: string) => void;
  shippingGroups: ShippingGroup[] | undefined;
  shippingGroupsLoading: boolean;
  shippingGroupsError: boolean;
  onRetryShippingGroups: () => void;
}

export function StepInfo({
  name,
  onNameChange,
  kindLabel,
  width,
  height,
  options,
  shippingGroupCode,
  onShippingGroupChange,
  shippingGroups,
  shippingGroupsLoading,
  shippingGroupsError,
  onRetryShippingGroups,
}: StepInfoProps) {
  const missing =
    !!shippingGroupCode &&
    !!shippingGroups &&
    !shippingGroups.some((g) => g.code === shippingGroupCode);

  return (
    <div className="flex max-w-[560px] flex-col gap-5 text-sm">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="publish-name">
          상품명{' '}
          <span className="text-muted-foreground text-xs font-normal">
            템플릿 이름에서 채웠어요
          </span>
        </Label>
        <Input
          id="publish-name"
          value={name}
          maxLength={255}
          onChange={(e) => onNameChange(e.target.value)}
        />
        {name.trim().length === 0 && (
          <p className="text-destructive text-xs">상품명을 적어 주세요.</p>
        )}
      </div>

      <div className="bg-muted/50 rounded-lg px-3.5 py-3 leading-7">
        <div>
          <span className="text-muted-foreground inline-block w-28">
            인쇄 종류
          </span>
          {kindLabel} · {width}×{height}mm
        </div>
        <div>
          <span className="text-muted-foreground inline-block w-28">
            와우프레스 제품
          </span>
          {options ? `${options.prodname} (${options.prodno})` : '-'}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>
          배송비 그룹{' '}
          <span className="text-muted-foreground text-xs font-normal">
            종류에 맞는 그룹을 골라 뒀어요
          </span>
        </Label>
        {shippingGroupsError ? (
          <div className="text-destructive flex items-center gap-2">
            배송비 그룹을 불러오지 못했어요.
            <button
              type="button"
              className="underline"
              onClick={onRetryShippingGroups}
            >
              다시 시도
            </button>
          </div>
        ) : (
          <Select
            value={shippingGroupCode || undefined}
            onValueChange={onShippingGroupChange}
            disabled={shippingGroupsLoading}
          >
            <SelectTrigger className="w-full">
              <SelectValue
                placeholder={
                  shippingGroupsLoading
                    ? '불러오는 중…'
                    : '배송비 그룹을 골라 주세요'
                }
              />
            </SelectTrigger>
            <SelectContent>
              {shippingGroups?.map((group) => (
                <SelectItem key={group.code} value={group.code}>
                  {group.name} ({group.code})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {missing && (
          <p className="text-destructive text-xs">
            {shippingGroupCode} 그룹이 없어요. 다른 그룹을 골라 주세요.
          </p>
        )}
      </div>
    </div>
  );
}
