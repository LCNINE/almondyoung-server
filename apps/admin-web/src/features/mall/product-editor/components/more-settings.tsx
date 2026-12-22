'use client';

import { useState, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { QuantityDiscountSection } from '../../pricing-detail/components/quantity-discount-section';
import { ProductDetailAddons } from '../../products-detail/components/addons';
import {
  PRODUCT_INFO_FIELDS,
  parseMoney,
  type BasicInformationFormValues,
} from '../../products-detail/components/general/basic-information-model';
import type { ReportWork } from '../../use-report-work';
import { CheckField } from './check-field';

type Flag =
  | 'isWholesaleOnly'
  | 'isOverseas'
  | 'isAddonOnly'
  | 'hideMembershipPriceForNonMembers'
  | 'isVisibleToMembersOnly';

const FLAGS: { key: Flag; label: string }[] = [
  { key: 'isWholesaleOnly', label: '도매 전용' },
  { key: 'isOverseas', label: '해외직구' },
  { key: 'isAddonOnly', label: '추가 상품 전용' },
  { key: 'hideMembershipPriceForNonMembers', label: '멤버십가 비공개' },
  { key: 'isVisibleToMembersOnly', label: '멤버십 회원만 보기' },
];

type Props = {
  masterId: string;
  versionId: string;
  info: BasicInformationFormValues;
  reporters: Record<'discount' | 'addons', ReportWork>;
  onChange: (change: Partial<BasicInformationFormValues>) => void;
};

export const DISCOUNT_ID = 'editor-discount';
export const ADDONS_ID = 'editor-addons';

function Fold({
  id,
  title,
  hint,
  children,
}: {
  id?: string;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(false);

  return (
    <details
      className="rounded-md border"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          setOpened(true);
        }
      }}
    >
      <summary id={id} className="cursor-pointer px-4 py-3 text-sm font-medium">
        {title}
        {hint && (
          <span className="ml-2 text-xs font-normal text-gray-500">{hint}</span>
        )}
      </summary>
      {opened && (
        <div className="flex flex-col gap-5 border-t p-4">{children}</div>
      )}
    </details>
  );
}

function isMoneyInput(value: string): boolean {
  const text = value.trim();

  return text === '' || (/^\d[\d,]*$/.test(text) && parseMoney(text) !== null);
}

function PriceField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [refused, setRefused] = useState(false);

  function handleChange(next: string) {
    const accepted = isMoneyInput(next);

    setRefused(!accepted);

    if (accepted) {
      onChange(next);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="numeric"
        placeholder="원"
        value={value}
        onChange={(event) => handleChange(event.target.value)}
      />
      {refused && (
        <p role="alert" className="text-xs text-destructive">
          0 이상의 숫자만 넣어 주세요.
        </p>
      )}
    </div>
  );
}

export function MoreSettings({
  masterId,
  versionId,
  info,
  reporters,
  onChange,
}: Props) {
  return (
    <div className="shadow-card rounded-lg bg-white">
      <Fold
        title="더 설정하기"
        hint="필요할 때만 쓰세요. 비워 둬도 판매를 시작할 수 있어요."
      >
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-medium">판매 대상</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {FLAGS.map(({ key, label }) => (
              <CheckField
                key={key}
                label={label}
                checked={info[key]}
                onChange={(checked) => onChange({ [key]: checked })}
              />
            ))}
          </div>
        </fieldset>

        <div className="grid max-w-md grid-cols-2 gap-4">
          <PriceField
            id="editor-supply-price"
            label="공급가"
            value={info.supplyPriceText}
            onChange={(supplyPriceText) => onChange({ supplyPriceText })}
          />
          <PriceField
            id="editor-market-price"
            label="시장가"
            value={info.marketPriceText}
            onChange={(marketPriceText) => onChange({ marketPriceText })}
          />
        </div>

        <Fold title="검색 노출">
          <div className="flex flex-col gap-2">
            <Label htmlFor="editor-seo-title">검색 결과 제목</Label>
            <Input
              id="editor-seo-title"
              value={info.seoTitle}
              onChange={(event) => onChange({ seoTitle: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="editor-seo-description">검색 결과 설명</Label>
            <Textarea
              id="editor-seo-description"
              value={info.seoDescription}
              onChange={(event) =>
                onChange({ seoDescription: event.target.value })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="editor-seo-keywords">검색 키워드</Label>
            <Input
              id="editor-seo-keywords"
              placeholder="쉼표로 나눠 주세요"
              value={info.seoKeywordsText}
              onChange={(event) =>
                onChange({ seoKeywordsText: event.target.value })
              }
            />
          </div>
        </Fold>

        <Fold title="상품정보 표">
          <div className="grid grid-cols-2 gap-4">
            {PRODUCT_INFO_FIELDS.map(({ key, label, placeholder }) => (
              <div key={key} className="flex flex-col gap-2">
                <Label htmlFor={`editor-info-${key}`}>{label}</Label>
                <Input
                  id={`editor-info-${key}`}
                  placeholder={placeholder}
                  value={info.productInfo[key] ?? ''}
                  onChange={(event) =>
                    onChange({
                      productInfo: {
                        ...info.productInfo,
                        [key]: event.target.value,
                      },
                    })
                  }
                />
              </div>
            ))}
          </div>
        </Fold>

        <Fold id={DISCOUNT_ID} title="수량 할인">
          <QuantityDiscountSection
            masterId={masterId}
            versionId={versionId}
            readonly={false}
            onWorkChange={reporters.discount}
          />
        </Fold>

        <Fold id={ADDONS_ID} title="추가 상품">
          <ProductDetailAddons
            masterId={masterId}
            versionId={versionId}
            onWorkChange={reporters.addons}
          />
        </Fold>
      </Fold>
    </div>
  );
}
