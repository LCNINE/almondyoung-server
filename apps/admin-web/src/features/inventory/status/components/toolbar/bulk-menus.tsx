'use client';

import { LIST_BUTTON } from '@/components/common/list-styles';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { StockLink } from '../../hooks/use-stock-link-batch';

type MenuItem = { name: string; denied: boolean; run: () => void };

function Menu({
  name,
  items,
  count,
  disabled,
}: {
  name: string;
  items: MenuItem[];
  count: number;
  disabled: boolean;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={LIST_BUTTON} disabled={disabled}>
          {name} ▾
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuLabel>
          {count > 0 ? `옵션 ${count}개 선택됨` : '선택한 항목이 없어요'}
        </DropdownMenuLabel>
        {items.map((item) => (
          <DropdownMenuItem
            key={item.name}
            disabled={disabled || count === 0 || item.denied}
            onSelect={item.run}
          >
            {item.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BulkMenus({
  count,
  disabled,
  denied,
  actions,
}: {
  count: number;
  disabled: boolean;
  denied: Record<'restock' | 'move' | 'link' | 'remove', boolean>;
  actions: {
    restock: () => void;
    moveProducts: () => void;
    moveOptions: () => void;
    link: (stockType: StockLink) => void;
    removeProducts: () => void;
    removeOptions: () => void;
  };
}) {
  return (
    <>
      <Menu
        name="선택된 상품 설정"
        count={count}
        disabled={disabled}
        items={[
          {
            name: '입고예정일 설정',
            denied: denied.restock,
            run: () => actions.restock(),
          },
          {
            name: '상품위치변경',
            denied: denied.move,
            run: () => actions.moveProducts(),
          },
          {
            name: '상품 삭제',
            denied: denied.remove,
            run: () => actions.removeProducts(),
          },
        ]}
      />
      <Menu
        name="선택된 옵션 설정"
        count={count}
        disabled={disabled}
        items={[
          {
            name: '옵션위치수정',
            denied: denied.move,
            run: () => actions.moveOptions(),
          },
          {
            name: '재고연동사용',
            denied: denied.link,
            run: () => actions.link('physical'),
          },
          {
            name: '재고연동미사용',
            denied: denied.link,
            run: () => actions.link('infinite'),
          },
          {
            name: '옵션삭제',
            denied: denied.remove,
            run: () => actions.removeOptions(),
          },
        ]}
      />
    </>
  );
}
