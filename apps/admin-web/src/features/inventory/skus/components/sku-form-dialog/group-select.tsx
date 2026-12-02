'use client';

import { useState } from 'react';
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
import { cn } from '@/lib/utils/ui';
import {
  SELECT_ARROW,
  SELECT_CHIP,
} from '@/features/order/matching/components/mockup-styles';

const NO_GROUP = '__no_group__';

type Group = { id: string; name: string; code?: string };

function matchesKeywords(_value: string, search: string, keywords?: string[]) {
  const query = search.trim().toLowerCase();

  return (keywords ?? []).some((word) => word.toLowerCase().includes(query))
    ? 1
    : 0;
}

export function GroupSelect({
  id,
  groups,
  value,
  onChange,
}: {
  id: string;
  groups: Group[];
  value: string;
  onChange: (groupId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = groups.find((g) => g.id === value);

  const pick = (groupId: string) => {
    onChange(groupId);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          className={cn(
            SELECT_CHIP,
            'relative h-[30px] min-w-0 flex-1 text-left text-[13px]'
          )}
        >
          <span className="truncate">{selected?.name ?? '그룹 없음'}</span>
          <ChevronDown aria-hidden="true" className={SELECT_ARROW} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] p-0"
      >
        <Command filter={matchesKeywords}>
          <CommandInput placeholder="그룹 이름이나 코드" />
          <CommandList className="max-h-[260px]">
            <CommandEmpty>찾는 그룹이 없습니다.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={NO_GROUP}
                keywords={['그룹 없음']}
                className="text-[13px]"
                onSelect={() => pick('')}
              >
                그룹 없음
              </CommandItem>
              {groups.map((g) => (
                <CommandItem
                  key={g.id}
                  value={g.id}
                  keywords={[g.name, g.code ?? '']}
                  className="text-[13px]"
                  onSelect={() => pick(g.id)}
                >
                  {g.name}
                  {g.code && (
                    <span className="ml-auto shrink-0 whitespace-nowrap pl-2 text-xs text-[#777]">
                      {g.code}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
