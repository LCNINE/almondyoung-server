'use client';

import { useState } from 'react';
import {
  Ban,
  CheckSquare,
  FileText,
  Link2Off,
  Mail,
  PackageX,
  Package,
  Printer,
  Tag,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils/ui';
import type { BulkAction } from '../../utils/work-rows';
import { LIST_BUTTON } from '@/components/common/list-styles';

export type BulkPick = BulkAction | 'sms' | 'shiphold' | 'shipunhold';

type Entry = {
  id: string;
  label: string;
  icon: LucideIcon;
  action?: BulkPick;
  /** 아직 쓸 수 없는 까닭 */
  unavailable?: string;
};

const NOT_BUILT = '아직 없는 기능';

const GROUPS: Entry[][] = [
  [
    {
      id: 'unmatch',
      label: '매칭삭제',
      icon: Link2Off,
      unavailable: NOT_BUILT,
    },
    { id: 'waybill', label: '송장삭제', icon: Tag, action: 'waybill' },
    { id: 'recall', label: '발송취소', icon: Truck, action: 'recall' },
  ],
  [
    {
      id: 'hold',
      label: '보류하기',
      icon: TriangleAlert,
      action: 'shiphold',
    },
    {
      id: 'unhold',
      label: '보류해제',
      icon: TriangleAlert,
      action: 'shipunhold',
    },
  ],
  [
    { id: 'cancel', label: '취소하기', icon: Ban, action: 'cancel' },
    { id: 'soldout', label: '품절취소', icon: PackageX, action: 'soldout' },
  ],
  [
    { id: 'print', label: '별도인쇄', icon: Printer, unavailable: NOT_BUILT },
    { id: 'unprint', label: '별도해제', icon: Printer, unavailable: NOT_BUILT },
  ],
  [
    { id: 'priority', label: '우선할당', icon: ThumbsUp, action: 'priority' },
    {
      id: 'unpriority',
      label: '할당취소',
      icon: ThumbsUp,
      action: 'unpriority',
    },
  ],
  [
    {
      id: 'exclude',
      label: '재고할당제외',
      icon: Package,
      action: 'hold',
    },
    {
      id: 'include',
      label: '할당제외해제',
      icon: Package,
      action: 'unhold',
    },
  ],
  [{ id: 'sms', label: '문자전송', icon: Mail, action: 'sms' }],
  [
    {
      id: 'statement',
      label: '거래명세서',
      icon: FileText,
      unavailable: NOT_BUILT,
    },
  ],
  [
    {
      id: 'remove',
      label: '주문삭제',
      icon: Trash2,
      unavailable: '결제·재고 기록이 남아야 해 취소로 처리',
    },
  ],
];

export function BulkMenu({
  canPick,
  onPick,
}: {
  canPick: (action: BulkPick) => boolean;
  onPick: (action: BulkPick) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            LIST_BUTTON,
            open && 'ring-2 ring-inset ring-[#2360c8]'
          )}
        >
          <CheckSquare className="size-4" />
          선택된 항목을
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={0}
        className="max-h-[min(720px,var(--radix-popover-content-available-height))] w-[190px] overflow-y-auto rounded-none border-[#ccc] bg-[#f4f4f4] p-3"
      >
        <p className="mb-2 flex items-center justify-center gap-1.5 text-[13px]">
          <CheckSquare className="size-4 text-[#2f7df6]" />
          선택된 항목을
        </p>
        {GROUPS.map((group) => (
          <div
            key={group[0].id}
            className="mb-2 space-y-1.5 border-b-2 border-[#cfcfcf] pb-2"
          >
            {group.map(({ id, label, icon: Icon, action, unavailable }) => {
              const reason =
                unavailable ??
                (action && !canPick(action) ? '권한 없음' : undefined);

              return (
                <button
                  key={id}
                  type="button"
                  disabled={reason !== undefined}
                  title={reason}
                  onClick={() => {
                    setOpen(false);

                    if (action) {
                      onPick(action);
                    }
                  }}
                  className="mx-auto flex h-[29px] w-[132px] items-center justify-center gap-1.5 rounded-[2px] border border-[#bbb] bg-white text-[13px] hover:border-[#7aa7d6] hover:bg-[#e9f2fc] disabled:cursor-not-allowed disabled:border-[#ccc] disabled:bg-[#f1f1f1] disabled:text-[#aaa]"
                >
                  <Icon className="size-4" />
                  {label}
                </button>
              );
            })}
          </div>
        ))}
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="mx-auto block h-[29px] w-[76px] rounded-[2px] border border-[#bf2a1e] bg-white text-[13px] text-[#bf2a1e]"
        >
          창닫기
        </button>
      </PopoverContent>
    </Popover>
  );
}
