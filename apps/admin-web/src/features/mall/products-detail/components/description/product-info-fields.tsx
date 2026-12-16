'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { PRODUCT_INFO_FIELDS } from '../general/basic-information-model';
import type { ProductInfoDraft, ProductInfoDraftKey } from './product-info-fill';

type Props = {
  value: ProductInfoDraft;
  onChange: (next: ProductInfoDraft) => void;
  aiFilled: ProductInfoDraftKey[];
  disabled?: boolean;
};

function AiMark() {
  return (
    <span className="rounded border border-zinc-300 px-1 text-[11px] font-semibold leading-4 text-zinc-700">
      AI
    </span>
  );
}

export function ProductInfoFields({ value, onChange, aiFilled, disabled }: Props) {
  const filled = new Set(aiFilled);
  const shortFields = PRODUCT_INFO_FIELDS.filter((field) => !field.multiline);
  const longFields = PRODUCT_INFO_FIELDS.filter((field) => field.multiline);

  const setInfo = (key: string, next: string) =>
    onChange({ ...value, productInfo: { ...value.productInfo, [key]: next } });

  return (
    <section className="flex flex-col gap-3 rounded-md border px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-bold">상품정보</h2>
          <p className="text-xs text-muted-foreground">
            기본 정보의 상품정보와 같은 칸입니다. 저장하면 상세설명과 같이 저장되고,
            스토어프론트 상품정보 표에 나갑니다.
          </p>
        </div>
        {aiFilled.length > 0 ? (
          <span className="text-xs text-zinc-700">
            AI 초안이 빈 칸 <b>{aiFilled.length}개</b>를 채웠습니다. 확인하고 고쳐 주세요.
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 md:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="focus-product-info-brand" className="text-xs">
            브랜드 {filled.has('brand') ? <AiMark /> : null}
          </Label>
          <Input
            id="focus-product-info-brand"
            value={value.brand}
            onChange={(event) => onChange({ ...value, brand: event.target.value })}
            placeholder="예: Permablend"
            disabled={disabled}
            className="h-8"
          />
        </div>
        {shortFields.map(({ key, label, placeholder }) => (
          <div key={key} className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`focus-product-info-${key}`} className="text-xs">
              {label} {filled.has(key) ? <AiMark /> : null}
            </Label>
            <Input
              id={`focus-product-info-${key}`}
              value={value.productInfo[key] ?? ''}
              onChange={(event) => setInfo(key, event.target.value)}
              placeholder={placeholder}
              disabled={disabled}
              className="h-8"
            />
          </div>
        ))}
        {longFields.map(({ key, label, placeholder }) => (
          <div key={key} className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-4">
            <Label htmlFor={`focus-product-info-${key}`} className="text-xs">
              {label} {filled.has(key) ? <AiMark /> : null}
            </Label>
            <Textarea
              id={`focus-product-info-${key}`}
              value={value.productInfo[key] ?? ''}
              onChange={(event) => setInfo(key, event.target.value)}
              placeholder={placeholder}
              disabled={disabled}
              className="min-h-14"
            />
          </div>
        ))}
      </div>
    </section>
  );
}
