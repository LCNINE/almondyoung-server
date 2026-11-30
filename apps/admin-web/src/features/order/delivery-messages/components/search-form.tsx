'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type {
  DeliveryMessageKeywordType,
  DeliveryMessageStage,
} from '@/lib/api/domains/orders/delivery-messages.client';
import { SALES_CHANNEL_SITE_OPTIONS } from '@/lib/api/domains/sales-channel/vocabulary';
import {
  keywordTypeOf,
  periodError,
  salesChannelOf,
  stageOf,
  type DeliveryMessageFilter,
} from '../lib/delivery-message-url';

const STAGES: { value: DeliveryMessageStage; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'before_waybill', label: '송장 전' },
  { value: 'after_waybill', label: '송장 후' },
];

const KEYWORD_TYPES: { value: DeliveryMessageKeywordType; label: string }[] = [
  { value: 'all', label: '통합검색' },
  { value: 'orderNo', label: '주문번호' },
  { value: 'recipient', label: '수령자' },
];

const FIELD = 'max-md:h-10 max-md:w-full';
const SELECT = `bg-white max-md:data-[size=default]:h-10 ${FIELD}`;
const CHOICE =
  'mr-2.5 inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 max-md:min-h-10';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="flex min-h-11 items-center border-b border-[#dfe2e7] bg-[#f5f6f8] px-5 font-semibold max-md:px-2.5 max-md:text-[13px]">
        {label}
      </div>
      <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 border-b border-[#dfe2e7] px-4 py-1 max-md:px-2 max-md:py-1.5">
        {children}
      </div>
    </>
  );
}

export function SearchForm({
  applied,
  canSearchRecipient,
  onSearch,
}: {
  applied: DeliveryMessageFilter;
  canSearchRecipient: boolean;
  onSearch: (filter: DeliveryMessageFilter) => void;
}) {
  const [draft, setDraft] = useState(applied);
  const [error, setError] = useState<string | null>(null);
  const appliedKey = JSON.stringify(applied);
  const [seenKey, setSeenKey] = useState(appliedKey);

  if (seenKey !== appliedKey) {
    setSeenKey(appliedKey);
    setDraft(applied);
    setError(null);
  }

  const change = (patch: Partial<DeliveryMessageFilter>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const submit = (event: FormEvent) => {
    event.preventDefault();

    const invalid = periodError(draft.from, draft.to);

    setError(invalid);

    if (!invalid) {
      onSearch({ ...draft, keyword: draft.keyword.trim() });
    }
  };

  return (
    <form onSubmit={submit} noValidate className="grid gap-3.5">
      <div className="grid grid-cols-[180px_1fr] border-t-2 border-primary max-md:grid-cols-[104px_1fr]">
        <Row label="검색조건">
          <Select
            value={draft.salesChannel ?? 'all'}
            onValueChange={(value) =>
              change({ salesChannel: salesChannelOf(value) })
            }
          >
            <SelectTrigger aria-label="판매처" className={`w-[200px] ${SELECT}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="max-md:min-h-10">
                판매처 전체
              </SelectItem>
              {SALES_CHANNEL_SITE_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  className="max-md:min-h-10"
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="date"
            aria-label="시작일"
            className={`w-36 bg-white ${FIELD}`}
            value={draft.from}
            onChange={(event) => change({ from: event.target.value })}
          />
          <span>~</span>
          <Input
            type="date"
            aria-label="종료일"
            className={`w-36 bg-white ${FIELD}`}
            value={draft.to}
            onChange={(event) => change({ to: event.target.value })}
          />
          {error && (
            <p role="alert" className="text-[#dc2626]">
              {error}
            </p>
          )}
        </Row>
        <Row label="진행상황">
          <RadioGroup
            aria-label="진행상황"
            className="flex flex-wrap gap-2"
            value={draft.stage}
            onValueChange={(value) => change({ stage: stageOf(value) })}
          >
            {STAGES.map((stage) => (
              <label key={stage.value} className={CHOICE}>
                <RadioGroupItem value={stage.value} />
                {stage.label}
              </label>
            ))}
          </RadioGroup>
        </Row>
        <Row label="필터">
          <label className={CHOICE}>
            <Checkbox
              checked={draft.highlightedOnly}
              onCheckedChange={(checked) =>
                change({ highlightedOnly: checked === true })
              }
            />
            강조 문구가 있는 것만 표시
          </label>
        </Row>
        <Row label="통합검색">
          <Select
            value={draft.keywordType}
            onValueChange={(value) =>
              change({ keywordType: keywordTypeOf(value) })
            }
          >
            <SelectTrigger
              aria-label="통합검색"
              className={`w-[120px] ${SELECT}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {KEYWORD_TYPES.filter(
                (type) => type.value !== 'recipient' || canSearchRecipient
              ).map((type) => (
                <SelectItem
                  key={type.value}
                  value={type.value}
                  className="max-md:min-h-10"
                >
                  {type.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            aria-label="검색어"
            className={`w-[220px] bg-white ${FIELD}`}
            value={draft.keyword}
            onChange={(event) => change({ keyword: event.target.value })}
          />
        </Row>
      </div>
      <div className="text-center">
        <Button
          type="submit"
          className="gap-1.5 has-[>svg]:px-4 max-md:min-h-11 max-md:w-full"
        >
          <Search />
          검색
        </Button>
      </div>
    </form>
  );
}
