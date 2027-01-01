'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { QuantityDiscountSection } from '../../pricing-detail/components/quantity-discount-section';
import { ProductDetailAddons } from '../../products-detail/components/addons';
import {
  PRODUCT_INFO_FIELDS,
  type BasicInformationFormValues,
} from '../../products-detail/components/general/basic-information-model';
import { cn } from '@/lib/utils/ui';
import type { MasterVersionDetailDto } from '@/lib/services/products/products-detail.types';
import type { ReportWork, SaveWith } from '../../use-report-work';
import {
  canTypeMoney,
  isUnfinishedMoney,
  readMoney,
  stripWon,
} from '../model/money';
import { CheckField } from './check-field';
import { CheckedInput } from './checked-input';
import { MembershipPurchase } from './membership-purchase';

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
  live?: MasterVersionDetailDto;
  isViewOnly?: boolean;
  onPrepare?: () => void;
  onRefused?: (error: unknown) => void;
  sendWrite: SaveWith;
  saveWith?: SaveWith;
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
  function write(text: string): string | null {
    if (!readMoney(text).ok) {
      return '0 이상의 숫자만 넣어 주세요.';
    }

    onChange(stripWon(text));

    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <CheckedInput
        id={id}
        inputMode="numeric"
        placeholder="원"
        value={value}
        canType={canTypeMoney}
        isUnfinished={isUnfinishedMoney}
        onWrite={write}
      />
    </div>
  );
}

function PrepareNotice({ onPrepare }: { onPrepare: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p className="text-gray-600">
        판매 중인 내용이에요. 고치려면 드래프트를 만들어야 해요.
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onPrepare}>
        드래프트 만들고 고치기
      </Button>
    </div>
  );
}

export function MoreSettings({
  masterId,
  versionId,
  info,
  reporters,
  live,
  isViewOnly = false,
  onPrepare,
  onRefused,
  sendWrite,
  saveWith,
  onChange,
}: Props) {
  return (
    <div className="shadow-card rounded-lg bg-white">
      <Fold
        title="더 설정하기"
        hint={
          live
            ? '필요할 때만 쓰세요.'
            : '필요할 때만 쓰세요. 비워 둬도 판매를 시작할 수 있어요.'
        }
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

        {live && (
          <MembershipPurchase
            live={live}
            hasDraft={versionId !== live.id}
            sendWrite={sendWrite}
          />
        )}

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
            {PRODUCT_INFO_FIELDS.map(
              ({ key, label, placeholder, multiline }) => {
                const Field = multiline ? Textarea : Input;

                return (
                  <div
                    key={key}
                    className={cn(
                      'flex flex-col gap-2',
                      multiline && 'col-span-2'
                    )}
                  >
                    <Label htmlFor={`editor-info-${key}`}>{label}</Label>
                    <Field
                      id={`editor-info-${key}`}
                      placeholder={placeholder}
                      value={info.productInfo[key] ?? ''}
                      onChange={({ target }: { target: { value: string } }) =>
                        onChange({
                          productInfo: {
                            ...info.productInfo,
                            [key]: target.value,
                          },
                        })
                      }
                    />
                  </div>
                );
              }
            )}
          </div>
        </Fold>

        <Fold id={DISCOUNT_ID} title="수량 할인">
          {onPrepare && !isViewOnly && <PrepareNotice onPrepare={onPrepare} />}
          <QuantityDiscountSection
            masterId={masterId}
            versionId={versionId}
            readonly={onPrepare !== undefined || isViewOnly}
            onWorkChange={reporters.discount}
            onRefused={onRefused}
            saveWith={saveWith}
          />
        </Fold>

        <Fold id={ADDONS_ID} title="추가 상품">
          {onPrepare && !isViewOnly && <PrepareNotice onPrepare={onPrepare} />}
          <fieldset disabled={isViewOnly} className="min-w-0">
            <ProductDetailAddons
              masterId={masterId}
              versionId={versionId}
              onWorkChange={reporters.addons}
              onRefused={onRefused}
              saveWith={saveWith}
            />
          </fieldset>
        </Fold>
      </Fold>
    </div>
  );
}
