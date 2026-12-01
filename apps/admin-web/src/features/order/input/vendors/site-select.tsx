'use client';

import { useState, type Ref } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { LIST_INPUT } from '@/features/order/history/components/list/list-dialog';
import type { ManualOrderVendorSite } from '@/lib/api/domains/orders/order-inputs.client';
import { cn } from '@/lib/utils/ui';
import { siteMark, VendorMark } from '../vendor-mark';
import { siteOf, VENDOR_SITE_GROUPS } from '../vendor-sites';

/** 배지를 보며 고르는 판매처 사이트 */
export function SiteSelect({
  id,
  ref,
  value,
  invalid,
  onChange,
}: {
  id: string;
  ref: Ref<HTMLButtonElement>;
  value: ManualOrderVendorSite | null;
  invalid: boolean;
  onChange: (site: ManualOrderVendorSite) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          ref={ref}
          id={id}
          aria-describedby={invalid ? `${id}-error` : undefined}
          type="button"
          className={cn(
            LIST_INPUT,
            'flex h-[30px] w-[300px] max-w-full items-center gap-2 text-left',
            invalid && 'border-[#b3261e]'
          )}
        >
          {value ? (
            <>
              <span className="shrink-0">
                <VendorMark kind={siteMark(value)} label="" />
              </span>
              {siteOf(value).label}
            </>
          ) : (
            <span className="text-[#707070]">판매처 사이트 검색/선택</span>
          )}
          <ChevronDown aria-hidden className="ml-auto size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[300px] p-0">
        <Command>
          <CommandInput placeholder="판매처 사이트 검색" />
          <CommandList className="max-h-[260px]">
            <CommandEmpty>
              찾는 사이트가 없습니다. 기타를 골라 주세요.
            </CommandEmpty>
            {VENDOR_SITE_GROUPS.map(({ title, sites }) => (
              <CommandGroup key={title} heading={title}>
                {sites.map((site) => (
                  <CommandItem
                    key={site.value}
                    value={site.label}
                    className="gap-2 text-[12px]"
                    onSelect={() => {
                      onChange(site.value);
                      setOpen(false);
                    }}
                  >
                    <span className="shrink-0">
                      <VendorMark kind={siteMark(site.value)} label="" />
                    </span>
                    {site.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
