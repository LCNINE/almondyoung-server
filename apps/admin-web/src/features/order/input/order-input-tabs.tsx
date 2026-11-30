import Link from 'next/link';

import { Button } from '@/components/ui/button';

const TABS = [
  { key: 'single', label: '건별', href: '/order/manual-single' },
  { key: 'bulk', label: '대량', href: '/order/manual-bulk' },
];

export function OrderInputTabs({ current }: { current: 'single' | 'bulk' }) {
  return (
    <nav aria-label="주문입력 방식" className="flex gap-2">
      {TABS.map((tab) => {
        const active = tab.key === current;

        return (
          <Button
            key={tab.key}
            asChild
            size="sm"
            variant={active ? 'default' : 'outline'}
          >
            <Link href={tab.href} aria-current={active ? 'page' : undefined}>
              {tab.label}
            </Link>
          </Button>
        );
      })}
    </nav>
  );
}
