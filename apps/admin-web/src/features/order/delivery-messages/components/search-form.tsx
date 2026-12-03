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

const FIELD =
  'h-[26px] rounded-[2px] border-[#ccc] bg-white px-2.5 text-[12px] text-[#555] shadow-none md:text-[12px] max-md:h-10 max-md:w-full';
const SELECT = `${FIELD} data-[size=default]:h-[26px] max-md:data-[size=default]:h-10`;
const CHOICE =
  'mr-2 inline-flex cursor-pointer items-center gap-1 max-md:min-h-10';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="flex min-h-[34px] items-center border-r border-b border-r-[#cecece] border-b-[#dbdbdb] bg-[#f6f6f6] py-1 pr-1 pl-5 font-bold max-md:pl-2.5">
        {label}
      </div>
      <div className="flex min-h-[34px] min-w-0 flex-wrap items-center gap-1.5 border-b border-[#dbdbdb] py-1 pr-1 pl-5 max-md:px-2 max-md:py-1.5">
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
    <form onSubmit={submit} noValidate className="grid gap-4">
      <div className="grid grid-cols-[180px_1fr] border-t-2 border-[#066d9b] max-md:grid-cols-[104px_1fr]">
        <Row label="검색조건">
          <Select
            value={draft.salesChannel ?? 'all'}
            onValueChange={(value) =>
              change({ salesChannel: salesChannelOf(value) })
            }
          >
            <SelectTrigger
              aria-label="판매처"
              className={`w-[200px] ${SELECT}`}
            >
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
            className={`w-32 ${FIELD}`}
            value={draft.from}
            onChange={(event) => change({ from: event.target.value })}
          />
          <span>~</span>
          <Input
            type="date"
            aria-label="종료일"
            className={`w-32 ${FIELD}`}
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
            className="flex flex-wrap gap-0"
            value={draft.stage}
            onValueChange={(value) => change({ stage: stageOf(value) })}
          >
            {STAGES.map((stage) => (
              <label key={stage.value} className={CHOICE}>
                <RadioGroupItem value={stage.value} className="size-3.5" />
                {stage.label}
              </label>
            ))}
          </RadioGroup>
        </Row>
        <Row label="필터">
          <label className={CHOICE}>
            <Checkbox
              className="size-3.5"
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
            className={`w-[200px] ${FIELD}`}
            value={draft.keyword}
            onChange={(event) => change({ keyword: event.target.value })}
          />
        </Row>
      </div>
      <div className="text-center">
        <Button
          type="submit"
          className="h-[34px] gap-1 rounded-[3px] border border-[#02467e] bg-[#025497] px-3 text-[15px] font-normal text-white hover:bg-[#02467e] has-[>svg]:px-3 max-md:min-h-11 max-md:w-full"
        >
          <Search />
          검색
        </Button>
      </div>
    </form>
  );
}
